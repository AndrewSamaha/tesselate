import { spawn } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cases, EXPECTED_OUTCOMES, moversCase, selectCases } from './check-recovery.mjs';
import { sanitizeFailure } from './recovery-report.mjs';
import {
  buildComparisonRecord,
  comparisonSummary,
  formatPairSummary,
  groupCaseRecords,
  parseCaseRecords,
} from './recovery-compare.mjs';

class UsageError extends Error {}

const root = fileURLToPath(new URL('../', import.meta.url));
const checkScript = join(root, 'scripts/check-recovery.mjs');
const compareScript = fileURLToPath(import.meta.url);

const usage = `Usage: node scripts/compare-recovery.mjs --baseline <checkout> --candidate <checkout> [selection] [options]

Selection:
  (none)                          The default quick pair.
  <case>                          One case from check-recovery.
  --extended [<group>]            The extended selection or one extended group.
  ${moversCase}                   The Movers before/after case.

Options:
  --baseline <checkout>           Prebuilt baseline checkout.
  --candidate <checkout>          Prebuilt candidate checkout.
  --baseline-expect <outcome>     Expected baseline outcome; requires --candidate-expect.
  --candidate-expect <outcome>    Expected candidate outcome; requires --baseline-expect.
  --trials <n>                    Paired trials, alternating side order (default 1).
  --json                          Write paired JSON Lines to stdout; summary to stderr.
  --out <file>                    Also write paired JSON Lines to a file.
  --help                          Show this help.

Outcomes: ${EXPECTED_OUTCOMES.join(', ')}
Exit codes: 0 parity or declared change; 1 a side failed or a comparison regressed; 2 invalid invocation or missing prerequisite.`;

const quote = argument => `'${argument.replaceAll("'", "'\\''")}'`;
const commandText = command => command.map(quote).join(' ');

function redactions(...targets) {
  return {
    checkout: root,
    target: targets.find(Boolean) ?? null,
    tmpRoot: realpathSync(tmpdir()),
  };
}

function runProblems(label, run) {
  const problems = [];
  const redacted = redactions(run.target);
  if (run.error) {
    problems.push({
      code: 'side-command-failed', severity: 'fatal', side: label,
      detail: sanitizeFailure(run.error, redacted) ?? `${label} failed`,
    });
  }
  if (run.signal) {
    problems.push({
      code: 'side-command-failed', severity: 'fatal', side: label,
      detail: `${label} ended on ${run.signal}`,
    });
  }
  if (run.exit_code === 2) {
    problems.push({
      code: 'side-prerequisite', severity: 'fatal', side: label,
      detail: `${label} could not start: invalid invocation or missing prerequisite`,
    });
  }
  for (const error of run.parse_errors) {
    problems.push({
      code: 'side-report-invalid', severity: 'fatal', side: label,
      detail: sanitizeFailure(error, redacted) ?? `${label} report is invalid`,
    });
  }
  return problems;
}

function runSide({ label, target, args, signal }) {
  return new Promise(resolve => {
    const command = [process.execPath, checkScript, ...args];
    let stdout = '';
    let error = null;
    let settled = false;
    const child = spawn(command[0], command.slice(1), {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // The child may already have exited.
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => process.stderr.write(chunk));
    child.on('error', cause => {
      error = `${label} could not spawn ${command[0]}: ${cause.message}`;
    });
    child.on('close', (exitCode, exitSignal) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      const parsed = parseCaseRecords(stdout, `${label} report`);
      resolve({
        target,
        exit_code: exitCode,
        signal: exitSignal,
        error,
        records: parsed.records,
        parse_errors: parsed.errors,
      });
    });
  });
}

function checkCheckout(label, path) {
  const binary = join(path, 'target/debug/tesselate');
  try {
    if (!statSync(binary).isFile()) throw new Error('not a file');
    accessSync(binary, constants.X_OK);
  } catch {
    throw new UsageError(`Missing executable ${binary} in the ${label} checkout. Run \`cargo build --locked --offline\` there first.`);
  }
  for (const file of ['tesselate.ts', 'workflow.ts', 'roles.ts']) {
    try {
      accessSync(join(path, 'omp', file), constants.R_OK);
    } catch (error) {
      throw new UsageError(`Missing workflow module ${join(path, 'omp', file)} in the ${label} checkout: ${error.message}`);
    }
  }
}

function selectionArguments(name, extended) {
  if (extended) return name === undefined ? ['--extended'] : ['--extended', name];
  return name === undefined ? [] : [name];
}

function sideCaseCommand({ target, caseName, expect }) {
  const command = [process.execPath, checkScript, caseName, '--target', target, '--json'];
  if (expect !== undefined) command.push('--expect', expect);
  return command;
}

function sideMeta({ target, command, runs }) {
  return {
    path: target,
    command,
    runs: runs.map(run => ({
      exit_code: run.exit_code,
      signal: run.signal,
      error: run.error,
      parse_errors: run.parse_errors,
    })),
    error: runs.map(run => run.error).filter(Boolean).join('; ') || null,
    parse_errors: runs.flatMap(run => run.parse_errors),
  };
}

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
  if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 6)) {
    throw new UsageError(`compare-recovery requires Node 22.6+ for --experimental-strip-types (running ${process.version}).`);
  }
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: {
      json: { type: 'boolean' },
      out: { type: 'string' },
      extended: { type: 'boolean' },
      baseline: { type: 'string' },
      candidate: { type: 'string' },
      'baseline-expect': { type: 'string' },
      'candidate-expect': { type: 'string' },
      trials: { type: 'string' },
    } });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values, positionals } = parsed;
  if (positionals.length > 1) throw new UsageError(usage);
  const [name] = positionals;
  if (!values.baseline || !values.candidate) throw new UsageError(usage);
  if (values.out === '') throw new UsageError(usage);
  const baselineExpect = values['baseline-expect'];
  const candidateExpect = values['candidate-expect'];
  if ((baselineExpect === undefined) !== (candidateExpect === undefined)) {
    throw new UsageError('--baseline-expect and --candidate-expect must be provided together.');
  }
  if (baselineExpect !== undefined) {
    if (name === undefined || values.extended) {
      throw new UsageError('Different expected outcomes require exactly one case.');
    }
    for (const outcome of [baselineExpect, candidateExpect]) {
      if (!EXPECTED_OUTCOMES.includes(outcome)) {
        throw new UsageError(`Unknown expected outcome ${JSON.stringify(outcome)}. Expected one of: ${EXPECTED_OUTCOMES.join(', ')}`);
      }
    }
  }
  let trials = 1;
  if (values.trials !== undefined) {
    if (!/^\d+$/.test(values.trials) || Number(values.trials) < 1) {
      throw new UsageError(`--trials must be a positive integer. ${usage}`);
    }
    trials = Number(values.trials);
  }

  let selected;
  try {
    selected = selectCases(name, Boolean(values.extended));
  } catch (error) {
    throw new UsageError(error.message);
  }
  if (!selected.length) throw new UsageError(`Empty selection. ${usage}`);

  let baselinePath;
  let candidatePath;
  try {
    baselinePath = realpathSync(values.baseline);
  } catch (error) {
    throw new UsageError(`Cannot use baseline ${JSON.stringify(values.baseline)}: ${error.message}`);
  }
  try {
    candidatePath = realpathSync(values.candidate);
  } catch (error) {
    throw new UsageError(`Cannot use candidate ${JSON.stringify(values.candidate)}: ${error.message}`);
  }
  checkCheckout('baseline', baselinePath);
  checkCheckout('candidate', candidatePath);

  const selectionArgs = selectionArguments(name, Boolean(values.extended));
  const sides = {
    baseline: { label: 'baseline', path: baselinePath, expect: baselineExpect },
    candidate: { label: 'candidate', path: candidatePath, expect: candidateExpect },
  };
  const fullCommands = Object.fromEntries(Object.entries(sides).map(([key, side]) => {
    const command = [process.execPath, checkScript, ...selectionArgs, '--target', side.path, '--json'];
    if (side.expect !== undefined) command.push('--expect', side.expect);
    return [key, command];
  }));
  const compareCommand = [process.execPath, compareScript,
    '--baseline', baselinePath, '--candidate', candidatePath, ...selectionArgs,
    ...(baselineExpect === undefined ? [] : ['--baseline-expect', baselineExpect, '--candidate-expect', candidateExpect]),
    ...(trials === 1 ? [] : ['--trials', String(trials)]),
    '--json'];

  const controller = new AbortController();
  const interrupt = signal => controller.abort(signal);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const started = performance.now();
  const runs = { baseline: [], candidate: [] };
  const order = [];
  try {
    for (let trial = 0; trial < trials && !controller.signal.aborted; trial++) {
      const first = trial % 2 === 0 ? 'baseline' : 'candidate';
      const sequence = first === 'baseline' ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
      order.push(`${first}-first`);
      for (const key of sequence) {
        if (controller.signal.aborted) break;
        const side = sides[key];
        const argsForSide = [...selectionArgs, '--target', side.path, '--json'];
        if (side.expect !== undefined) argsForSide.push('--expect', side.expect);
        const run = await runSide({ label: side.label, target: side.path, args: argsForSide, signal: controller.signal });
        runs[key].push(run);
      }
    }
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
  const elapsed = Math.round(performance.now() - started);

  const records = [];
  const runLevelProblems = {
    baseline: runs.baseline.flatMap(run => runProblems('baseline', run)),
    candidate: runs.candidate.flatMap(run => runProblems('candidate', run)),
  };
  const grouped = {
    baseline: runs.baseline.map(run => groupCaseRecords(run.records, selected, 'baseline')),
    candidate: runs.candidate.map(run => groupCaseRecords(run.records, selected, 'candidate')),
  };
  for (const caseName of selected) {
    const group = cases.get(caseName)?.group ?? null;
    const baselineTrials = [];
    const candidateTrials = [];
    const problems = [...runLevelProblems.baseline, ...runLevelProblems.candidate];
    const warnings = [];
    for (const index of runs.baseline.keys()) {
      const found = grouped.baseline[index].byCase.get(caseName) ?? [];
      baselineTrials.push(...found);
      problems.push(...(grouped.baseline[index].problemsByCase.get(caseName) ?? []));
    }
    for (const index of runs.candidate.keys()) {
      const found = grouped.candidate[index].byCase.get(caseName) ?? [];
      candidateTrials.push(...found);
      problems.push(...(grouped.candidate[index].problemsByCase.get(caseName) ?? []));
    }
    const record = buildComparisonRecord({
      caseName,
      group,
      baselineTrials,
      candidateTrials,
      baselineMeta: sideMeta({ target: baselinePath, command: fullCommands.baseline, runs: runs.baseline }),
      candidateMeta: sideMeta({ target: candidatePath, command: fullCommands.candidate, runs: runs.candidate }),
      rerun: {
        baseline: sideCaseCommand({ target: baselinePath, caseName, expect: baselineExpect }),
        candidate: sideCaseCommand({ target: candidatePath, caseName, expect: candidateExpect }),
        compare: compareCommand,
      },
      order,
      compareElapsedMs: elapsed,
      problems,
      warnings,
    });
    records.push(record);
  }

  const json = Boolean(values.json);
  const output = records.map(record => JSON.stringify(record)).join('\n') + (records.length ? '\n' : '');
  if (values.out) {
    try {
      writeFileSync(values.out, output);
    } catch (error) {
      throw new UsageError(`Cannot write ${JSON.stringify(values.out)}: ${error.message}`);
    }
  }
  if (json) process.stdout.write(output);
  const report = json ? line => console.error(line) : line => console.log(line);
  for (const record of records) report(formatPairSummary(record));
  report(`SUMMARY ${comparisonSummary(records, elapsed)}`);
  report(`RERUN baseline: ${commandText(fullCommands.baseline)}`);
  report(`RERUN candidate: ${commandText(fullCommands.candidate)}`);
  report(`RERUN compare: ${commandText(compareCommand)}`);

  const sidePrerequisite = [...runs.baseline, ...runs.candidate].some(run => run.exit_code === 2);
  if (sidePrerequisite) {
    process.exitCode = 2;
  } else if (records.some(record => !record.passed)) {
    process.exitCode = 1;
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
