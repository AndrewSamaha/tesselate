import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { accessSync, constants, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildCaseRecord, parseReportLines, receiptReplayDelta, reportSummary, sanitizeFailure } from './recovery-report.mjs';
import { cases, defaultSelection, EXPECTED_OUTCOMES, groups, moversCase, selectCases, UsageError } from './recovery-cases.mjs';

const caseTimeoutMs = 90_000;
const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = `
import {runReasoningSmoke} from './omp/tesselate.test.ts';
const [binary, name, modulesDir, expect, capacity] = process.argv.slice(1);
try {
  await runReasoningSmoke(binary, Number(capacity), false, false, false, name,
    observation => process.send({ observation }), { modulesDir, expect });
  process.send('fixture-assertions-passed');
} catch (error) {
  process.send({ error: String(error.message ?? error).split('\\n')[0] });
  throw error;
}
`;

const usage = `Usage: node scripts/check-recovery.mjs
       node scripts/check-recovery.mjs [--json] [--target <checkout>]
       node scripts/check-recovery.mjs [--json] ${defaultSelection.join(' | ')} [--target <checkout>]
       node scripts/check-recovery.mjs <case> [--json] [--target <checkout>] [--expect <outcome>]
       node scripts/check-recovery.mjs --extended [--json] [<group>] [--target <checkout>]
       node scripts/check-recovery.mjs ${moversCase} [--json] [--target <checkout>] [--expect stopped|admitted]
       node scripts/check-recovery.mjs --validate-report <report.jsonl>
Cases: ${[...cases.keys()].join(', ')}
Extended groups: ${groups.map(group => group.id).join(', ')}
--expect overrides one selected case's expected outcome: ${EXPECTED_OUTCOMES.join(', ')}.
Exit codes: 0 all selected cases passed; 1 a case or report failed; 2 invalid invocation or missing prerequisite.`;

function killGroup(group) {
  try {
    process.kill(-group, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

function stopDetachedWorkers(sandbox) {
  const listing = spawnSync('/bin/ps', ['-axo', 'pgid=,args=', '-ww'], { encoding: 'utf8', timeout: 3_000, maxBuffer: 8 * 1024 * 1024 });
  if (listing.status !== 0) throw new Error('Could not inspect detached fixture processes.');
  const groups = new Set();
  for (const line of listing.stdout.split('\n')) {
    const entry = line.trim().match(/^(\d+)\s+(.+)$/);
    if (entry?.[2].includes(`${sandbox}/`)) groups.add(Number(entry[1]));
  }
  for (const group of groups) killGroup(group);
}

async function runCase(spec, signal, observations, { binary, modulesDir, expect, target }) {
  const name = spec.name;
  const sandbox = mkdtempSync(join(realpathSync(tmpdir()), 'tesselate-check-'));
  const path = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  const toolPath = [dirname(process.execPath), ...path, '/usr/bin', '/bin'].join(delimiter);
  const redactions = { sandbox, checkout: root, target, tmpRoot: realpathSync(tmpdir()) };
  let passed = false;
  let child;
  let timer;
  let stopped;
  let asserted = false;
  let failureDetail;
  const caseFailure = (kind, message) => {
    const detail = sanitizeFailure(message, redactions) || 'case failed without detail';
    const error = new Error(detail);
    error.recoveryFailure = { kind, detail };
    return error;
  };
  const stop = (kind, message) => {
    stopped ??= { kind, message };
    if (child?.pid) killGroup(child.pid);
  };
  const interrupt = () => stop('interrupted', `interrupted by ${signal.reason}`);
  try {
    child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '--eval', fixture, binary, name, modulesDir, Array.isArray(expect) ? expect[0] : expect, String(spec.capacity ?? 2)], {
      cwd: root,
      detached: true,
      env: {
        PATH: toolPath, HOME: sandbox, TMPDIR: sandbox,
        XDG_CACHE_HOME: join(sandbox, 'cache'), XDG_CONFIG_HOME: join(sandbox, 'config'), XDG_DATA_HOME: join(sandbox, 'data'),
        GIT_CONFIG_NOSYSTEM: '1',
      },
      stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    });
    child.stdout.pipe(process.stderr);
    child.on('message', message => {
      if (message === 'fixture-assertions-passed') asserted = true;
      if (message?.observation) observations.push(message.observation);
      if (message?.error) failureDetail = message.error;
    });
    timer = setTimeout(() => stop('timeout', `timed out after ${caseTimeoutMs / 1000}s`), caseTimeoutMs);
    signal.addEventListener('abort', interrupt, { once: true });
    if (signal.aborted) interrupt();
    const [code, exitSignal] = await once(child, 'close');
    if (stopped) throw caseFailure(stopped.kind, stopped.message);
    if (code !== 0) {
      const kind = exitSignal ? 'crash' : failureDetail ? 'fixture' : 'exit';
      throw caseFailure(kind, exitSignal ? `child terminated by ${exitSignal}` : `child exited ${code}${failureDetail ? `: ${failureDetail}` : ''}`);
    }
    if (!asserted) throw caseFailure('harness', 'child exited before confirming fixture assertions');
    const final = observations.find(row => row.point === 'final');
    if (!final) throw caseFailure('harness', 'fixture finished without reporting a final observation');
    const observed = final.recovery_outcome ?? final.workflow_state;
    const expectedOutcomes = Array.isArray(expect) ? expect : [expect];
    if (!expectedOutcomes.includes(observed)) {
      throw caseFailure('outcome', `fixture did not reach expected outcome: ${expectedOutcomes.join(' or ')} (observed ${observed})`);
    }
    const replay = receiptReplayDelta(observations, final);
    const unmet = [];
    for (const [description, verify] of spec.checks) {
      let ok = false;
      try {
        ok = verify(final, { observations, replay });
      } catch {
        ok = false;
      }
      if (!ok) unmet.push(description);
    }
    if (unmet.length) throw caseFailure('observation', `required observation not met: ${unmet.join('; ')}`);
    passed = true;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', interrupt);
    try {
      if (!passed) {
        if (child?.pid) killGroup(child.pid);
        stopDetachedWorkers(sandbox);
      }
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  }
}

const commonHooks = ['startFeature', 'workflowRecord', 'isRunId'];
const responseHooks = [...commonHooks, 'setFaultInjectorForTests', 'attachDriver', 'extendPolicy',
  'resumeRecord', 'workflowStatus', 'promptId', 'driverRepair', 'AwaitingInput'];
const crashHooks = [...commonHooks, 'setFaultInjectorForTests', 'resumeFeature', 'workflowStatus'];
const hooksForCase = name => name === moversCase || ['response-auto', 'verdict-unrepairable', 'verdict-truncated', 'response-bound'].includes(name)
  ? responseHooks
  : name.startsWith('crash-') ? crashHooks : commonHooks;

function checkTargetModules(modulesDir, required) {
  const probe = `
const required = ${JSON.stringify(required)};
let extension;
try { extension = await import(process.argv[1]); }
catch (error) { console.error(String(error?.message ?? error).split('\\n')[0]); process.exit(3); }
const missing = required.filter(name => typeof extension[name] !== 'function');
if (missing.length) { console.error(\`missing workflow hooks: \${missing.join(', ')}\`); process.exit(4); }
`;
  const result = spawnSync(process.execPath,
    ['--experimental-strip-types', '--input-type=module', '--eval', probe, pathToFileURL(join(modulesDir, 'tesselate.ts')).href],
    { cwd: root, encoding: 'utf8', timeout: 15_000 });
  if (result.error) throw new UsageError(`Cannot load target workflow modules in ${modulesDir}: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim().split('\n').find(Boolean)
      ?? `module probe exited ${result.status}`;
    throw new UsageError(`Target workflow modules in ${modulesDir} are incompatible with this harness: ${detail}`);
  }
}

function reportIdentity(target, binary) {
  const digest = names => {
    const hash = createHash('sha256');
    for (const name of names) hash.update(readFileSync(name)).update('\0');
    return hash.digest('hex');
  };
  const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: target, encoding: 'utf8' });
  const fixtureFiles = [
    'omp/tesselate.test.ts',
    ...readdirSync(join(root, 'omp/tests/fixtures')).filter(name => /\.(?:cjs|ts)$/.test(name)).map(name => `omp/tests/fixtures/${name}`),
    ...readdirSync(join(root, 'omp/oracles')).filter(name => name.endsWith('.cjs')).map(name => `omp/oracles/${name}`),
  ].sort();
  return {
    revision: head.status === 0 ? head.stdout.trim() : null,
    fixture_sha256: digest(fixtureFiles.map(name => join(root, name))),
    fixture_files_sha256: Object.fromEntries(fixtureFiles.map(name =>
      [name, createHash('sha256').update(readFileSync(join(root, name))).digest('hex')])),
    binary_sha256: createHash('sha256').update(readFileSync(binary)).digest('hex'),
    workflow_modules_sha256: digest(['tesselate.ts', 'workflow.ts', 'roles.ts'].map(name => join(target, 'omp', name))),
    node_version: process.version,
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
  };
}

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  if (args[0] === '--validate-report') {
    if (args.length !== 2) throw new UsageError(usage);
    let text;
    try {
      text = readFileSync(args[1], 'utf8');
    } catch (error) {
      throw new UsageError(`Cannot read report ${JSON.stringify(args[1])}: ${error.message}`);
    }
    const records = parseReportLines(text, args[1]);
    console.log(`VALID ${args[1]}: ${reportSummary(records)}`);
    return;
  }
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, tokens: true, options: {
      json: { type: 'boolean' }, extended: { type: 'boolean' }, target: { type: 'string' }, expect: { type: 'string' },
    } });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values, positionals, tokens } = parsed;
  const options = tokens.filter(token => token.kind === 'option').map(token => token.name);
  if (new Set(options).size !== options.length) throw new UsageError(usage);
  if (positionals.length > 1) throw new UsageError(usage);
  const [name] = positionals;
  if (values.target === '') throw new UsageError(usage);
  const compareMovers = name === moversCase && !values.extended;
  const singleCase = name !== undefined && !values.extended;
  if (values.expect !== undefined) {
    if (!singleCase) throw new UsageError(`--expect requires exactly one case. ${usage}`);
    if (!EXPECTED_OUTCOMES.includes(values.expect)) {
      throw new UsageError(`Unknown expected outcome ${JSON.stringify(values.expect)}. Expected one of: ${EXPECTED_OUTCOMES.join(', ')}`);
    }
  }
  const selection = selectCases(name, values.extended);
  if (!selection.length) throw new UsageError(`Empty selection. ${usage}`);
  let target;
  try {
    target = values.target ? realpathSync(values.target) : root;
  } catch (error) {
    throw new UsageError(`Cannot use target ${JSON.stringify(values.target)}: ${error.message}`);
  }
  const binary = join(target, 'target/debug/tesselate');
  const modulesDir = join(target, 'omp');
  try {
    if (!statSync(binary).isFile()) throw new Error('not a file');
    accessSync(binary, constants.X_OK);
  } catch {
    throw new UsageError(`Missing executable ${binary}. Run \`cargo build --locked --offline\` in the target checkout first.`);
  }
  try {
    for (const file of ['tesselate.ts', 'workflow.ts', 'roles.ts']) accessSync(join(modulesDir, file), constants.R_OK);
  } catch (error) {
    throw new UsageError(`Missing workflow module in ${modulesDir}: ${error.message}`);
  }
  checkTargetModules(modulesDir, [...new Set(selection.flatMap(hooksForCase))].sort());
  const json = Boolean(values.json);
  const identity = json ? reportIdentity(target, binary) : undefined;
  const controller = new AbortController();
  const interrupt = signal => controller.abort(signal);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const started = performance.now();
  try {
    let failures = 0;
    let attempted = 0;
    for (const name of selection) {
      if (controller.signal.aborted) break;
      attempted++;
      const spec = { name, checks: [], ...(cases.get(name) ?? {}) };
      const start = performance.now();
      const observations = [];
      const expect = values.expect ?? (compareMovers ? 'admitted' : spec.expect);
      let failure = null;
      try {
        await runCase(spec, controller.signal, observations, { binary, modulesDir, expect, target });
      } catch (error) {
        failures++;
        failure = error.recoveryFailure ?? {
          kind: 'harness',
          detail: sanitizeFailure(error.message, { checkout: root, target, tmpRoot: realpathSync(tmpdir()) }) || 'case failed without detail',
        };
      }
      const elapsed = Math.round(performance.now() - start);
      const final = observations.find(row => row.point === 'final');
      const replay = receiptReplayDelta(observations, final);
      const observed = final?.recovery_outcome ?? final?.workflow_state ?? null;
      if (failure !== null) {
        console.error(`FAIL ${name} ${elapsed} ms: ${failure.detail}`);
        const command = [join(root, 'scripts/check-recovery.mjs'), ...args];
        const quoted = command.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(' ');
        console.error(`Rerun from the same directory: node ${quoted}`);
      } else if (!json) {
        let evidence;
        if (compareMovers || replay) {
          evidence = replay
            ? `${final.mock_provider_calls} mock provider call(s); receipt replay added ${replay.mock_provider_calls} calls, ${replay.coder_launches} coder launches and ${replay.full_reviewer_launches} full reviewer launches`
            : `${final.admitted_verdicts} admitted verdicts, ${final.conflicting_reviewer_verdicts} from the conflicting reviewer, ${final.correction_calls_reserved} correction reservations`;
        } else {
          evidence = spec.describe ? spec.describe(final) : 'required observations met';
        }
        const group = cases.get(name)?.group;
        console.log(`PASS ${name}${group ? ` [${group}]` : ''} ${elapsed} ms (${observed}): ${evidence}`);
      }
      if (json) {
        console.log(JSON.stringify(buildCaseRecord({
          caseName: name,
          group: cases.get(name)?.group ?? null,
          identity,
          passed: failure === null,
          elapsedMs: elapsed,
          expectedOutcome: expect,
          observations,
          failure,
          redactions: { checkout: root, target, tmpRoot: realpathSync(tmpdir()) },
        })));
      }
    }
    if (!json) console.log(`SUMMARY ${attempted - failures} passed, ${failures} failed, ${attempted} attempted in ${Math.round(performance.now() - started)} ms`);
    if (failures || controller.signal.aborted || attempted < selection.length) process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
