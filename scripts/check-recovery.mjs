import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cases = ['response-auto', 'verdict-unrepairable'];
const caseTimeoutMs = 90_000;
const root = fileURLToPath(new URL('../', import.meta.url));
const binary = join(root, 'target/debug/tesselate');
const fixture = `
import {runReasoningSmoke} from './omp/tesselate.test.ts';
const [binary, name] = process.argv.slice(1);
await runReasoningSmoke(binary, 2, false, false, false, name);
process.send('fixture-assertions-passed');
`;
const usage = `Usage: node scripts/check-recovery.mjs [${cases.join(' | ')}]`;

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

async function runCase(name, signal) {
  const sandbox = mkdtempSync(join(realpathSync(tmpdir()), 'tesselate-check-'));
  const path = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  const toolPath = [dirname(process.execPath), ...path, '/usr/bin', '/bin'].join(delimiter);
  let passed = false;
  let child;
  let timer;
  let stopped;
  let asserted = false;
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
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    child.on('message', message => { if (message === 'fixture-assertions-passed') asserted = true; });
    timer = setTimeout(() => stop(`timed out after ${caseTimeoutMs / 1000}s`), caseTimeoutMs);
    signal.addEventListener('abort', interrupt, { once: true });
    if (signal.aborted) interrupt();
    const [code, exitSignal] = await once(child, 'close');
    if (stopped) throw new Error(stopped);
    if (code !== 0) throw new Error(exitSignal ? `child terminated by ${exitSignal}` : `child exited ${code}`);
    if (!asserted) throw new Error('child exited before confirming fixture assertions');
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

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  if (args.length > 1 || (args.length === 1 && !cases.includes(args[0]))) {
    throw new Error(usage);
  }
  try {
    if (!statSync(binary).isFile()) throw new Error('not a file');
    accessSync(binary, constants.X_OK);
  } catch {
    throw new Error('Missing executable target/debug/tesselate. Run `cargo build --locked --offline` from the Tesselate checkout first.');
  }
  const selection = args.length ? args : cases;
  const controller = new AbortController();
  const interrupt = signal => controller.abort(signal);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    let failures = 0;
    for (const name of selection) {
      if (controller.signal.aborted) break;
      const start = performance.now();
      try {
        await runCase(name, controller.signal);
        console.log(`PASS ${name} ${Math.round(performance.now() - start)} ms`);
      } catch (error) {
        failures++;
        console.error(`FAIL ${name} ${Math.round(performance.now() - start)} ms: ${error.message}`);
        console.error(`Rerun from Tesselate: node scripts/check-recovery.mjs ${name}`);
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
