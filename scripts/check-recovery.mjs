import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { accessSync, constants, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const expected = new Map([['response-auto', 'finished'], ['verdict-unrepairable', 'stopped']]);
const cases = [...expected.keys()];
const caseTimeoutMs = 90_000;
const root = fileURLToPath(new URL('../', import.meta.url));
const binary = join(root, 'target/debug/tesselate');
const fixture = `
import {runReasoningSmoke} from './omp/tesselate.test.ts';
const [binary, name] = process.argv.slice(1);
try {
  await runReasoningSmoke(binary, 2, false, false, false, name, observation => process.send({ observation }));
  process.send('fixture-assertions-passed');
} catch (error) {
  process.send({ error: String(error.message ?? error).split('\\n')[0] });
  throw error;
}
`;
const usage = `Usage: node scripts/check-recovery.mjs [--json] [${cases.join(' | ')}]`;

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

async function runCase(name, signal, observations, json) {
  const sandbox = mkdtempSync(join(realpathSync(tmpdir()), 'tesselate-check-'));
  const path = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  const toolPath = [dirname(process.execPath), ...path, '/usr/bin', '/bin'].join(delimiter);
  let passed = false;
  let child;
  let timer;
  let stopped;
  let asserted = false;
  let failureDetail;
  const stop = reason => {
    stopped ??= reason;
    if (child?.pid) killGroup(child.pid);
  };
  const interrupt = () => stop(`interrupted by ${signal.reason}`);
  try {
    child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '--eval', fixture, binary, name], {
      cwd: root,
      detached: true,
      env: { PATH: toolPath, HOME: sandbox, TMPDIR: sandbox, GIT_CONFIG_NOSYSTEM: '1' },
      stdio: ['ignore', json ? process.stderr : 'inherit', 'inherit', 'ipc'],
    });
    child.on('message', message => {
      if (message === 'fixture-assertions-passed') asserted = true;
      if (message?.observation) observations.push(message.observation);
      if (message?.error) failureDetail = message.error;
    });
    timer = setTimeout(() => stop(`timed out after ${caseTimeoutMs / 1000}s`), caseTimeoutMs);
    signal.addEventListener('abort', interrupt, { once: true });
    if (signal.aborted) interrupt();
    const [code, exitSignal] = await once(child, 'close');
    if (stopped) throw new Error(stopped);
    if (code !== 0) throw new Error(exitSignal ? `child terminated by ${exitSignal}` : `child exited ${code}${failureDetail ? `: ${failureDetail}` : ''}`);
    if (!asserted) throw new Error('child exited before confirming fixture assertions');
    if (!observations.some(row => row.point === 'final')) throw new Error('fixture finished without reporting a final observation');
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

function reportIdentity() {
  const digest = names => {
    const hash = createHash('sha256');
    for (const name of names) hash.update(readFileSync(join(root, name))).update('\0');
    return hash.digest('hex');
  };
  const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return {
    revision: head.status === 0 ? head.stdout.trim() : null,
    fixture_sha256: digest(['omp/tesselate.test.ts']),
    binary_sha256: createHash('sha256').update(readFileSync(binary)).digest('hex'),
    workflow_modules_sha256: digest(['omp/tesselate.ts', 'omp/workflow.ts', 'omp/roles.ts']),
    node_version: process.version,
  };
}

function replayDelta(observations, final) {
  const baseline = observations.find(row => row.point === 'before_receipt_replay');
  if (!baseline || !final) return null;
  const counters = ['coder_launches', 'coding_attempts', 'full_reviewer_launches', 'review_rounds',
    'admitted_verdicts', 'correction_calls_reserved', 'mock_provider_calls'];
  return Object.fromEntries(counters.map(key => [key, baseline[key] == null || final[key] == null ? null : final[key] - baseline[key]]));
}

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  const json = args.includes('--json');
  const requestedCases = args.filter(arg => arg !== '--json');
  if (args.length - requestedCases.length > 1 || requestedCases.length > 1 || requestedCases.some(name => !expected.has(name))) {
    throw new Error(usage);
  }
  try {
    if (!statSync(binary).isFile()) throw new Error('not a file');
    accessSync(binary, constants.X_OK);
  } catch {
    throw new Error('Missing executable target/debug/tesselate. Run `cargo build --locked --offline` from the Tesselate checkout first.');
  }
  const selection = requestedCases.length ? requestedCases : cases;
  const identity = json ? reportIdentity() : undefined;
  const controller = new AbortController();
  const interrupt = signal => controller.abort(signal);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    let failures = 0;
    for (const name of selection) {
      if (controller.signal.aborted) break;
      const start = performance.now();
      const observations = [];
      let failure = null;
      try {
        await runCase(name, controller.signal, observations, json);
      } catch (error) {
        failures++;
        failure = error.message;
      }
      const elapsed = Math.round(performance.now() - start);
      const final = observations.find(row => row.point === 'final');
      const replay = replayDelta(observations, final);
      if (failure !== null) {
        console.error(`FAIL ${name} ${elapsed} ms: ${failure}`);
        console.error(`Rerun from Tesselate: node scripts/check-recovery.mjs ${name}${json ? ' --json' : ''}`);
      } else if (!json) {
        const evidence = replay
          ? `${final.mock_provider_calls} mock provider call(s); receipt replay added ${replay.mock_provider_calls} calls, ${replay.coder_launches} coder launches and ${replay.full_reviewer_launches} full reviewer launches`
          : `${final.admitted_verdicts} admitted verdicts, ${final.conflicting_reviewer_verdicts} from the conflicting reviewer, ${final.correction_calls_reserved} correction reservations`;
        console.log(`PASS ${name} ${elapsed} ms (${final.workflow_state}): ${evidence}`);
      }
      if (json) {
        console.log(JSON.stringify({ schema_version: 1, case: name, ...identity, passed: failure === null,
          elapsed_ms: elapsed, expected_outcome: expected.get(name), observed_outcome: final?.workflow_state ?? null,
          observations, receipt_replay_delta: replay, error: failure }));
      }
    }
    if (failures || controller.signal.aborted) process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

await main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
