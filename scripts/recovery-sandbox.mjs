// Disposable state shared by the recovery fixtures and the target module
// preflight. The environment is an allowlist, not an OS sandbox: target modules
// still run as ordinary local code with the caller's user permissions.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, constants, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { UsageError } from './recovery-cases.mjs';
import { sanitizeFailure } from './recovery-report.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const preflightTimeoutMs = 15_000;
const diagnosticsLimit = 4_096;

export const targetModules = Object.freeze(['tesselate.ts', 'workflow.ts', 'roles.ts']);

export function createSandbox(prefix = 'tesselate-check-') {
  return realpathSync(mkdtempSync(join(realpathSync(tmpdir()), prefix)));
}

export function sandboxEnvironment(sandbox) {
  const path = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  return {
    PATH: [dirname(process.execPath), ...path, '/usr/bin', '/bin'].join(delimiter),
    HOME: sandbox,
    TMPDIR: sandbox,
    XDG_CACHE_HOME: join(sandbox, 'cache'),
    XDG_CONFIG_HOME: join(sandbox, 'config'),
    XDG_DATA_HOME: join(sandbox, 'data'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
}

export function killGroup(group) {
  try {
    process.kill(-group, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

const probe = required => `
const required = ${JSON.stringify(required)};
let extension;
try { extension = await import(process.argv[1]); }
catch (error) { console.error(String(error?.message ?? error).split('\\n')[0]); process.exit(3); }
const missing = required.filter(name => typeof extension[name] !== 'function');
if (missing.length) { console.error(\`missing workflow hooks: \${missing.join(', ')}\`); process.exit(4); }
`;

export async function preflightTargetModules(modulesDir, required, { signal, timeoutMs = preflightTimeoutMs } = {}) {
  for (const file of targetModules) {
    try {
      accessSync(join(modulesDir, file), constants.R_OK);
    } catch (error) {
      throw new UsageError(`Missing workflow module in ${modulesDir}: ${error.message}`);
    }
  }
  if (signal?.aborted) throw new UsageError('Target workflow module preflight was interrupted before it started.');
  const sandbox = createSandbox('tesselate-preflight-');
  const redactions = { sandbox, checkout: root, target: dirname(modulesDir), tmpRoot: realpathSync(tmpdir()) };
  let child;
  let timer;
  let stopped;
  let spawnError;
  let stdout = '';
  let stderr = '';
  let loaded = false;
  const stop = reason => {
    stopped ??= reason;
    if (child?.pid) killGroup(child.pid);
  };
  const interrupt = () => stop('was interrupted before it completed');
  try {
    child = spawn(process.execPath,
      ['--experimental-strip-types', '--input-type=module', '--eval', probe(required), pathToFileURL(join(modulesDir, 'tesselate.ts')).href],
      { cwd: sandbox, detached: true, env: sandboxEnvironment(sandbox), stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(0, diagnosticsLimit); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(0, diagnosticsLimit); });
    child.on('error', error => {
      spawnError ??= error;
      if (child?.pid) stop('could not start');
    });
    timer = setTimeout(() => stop(`did not finish loading within ${timeoutMs} ms`), timeoutMs);
    signal?.addEventListener('abort', interrupt, { once: true });
    let close = [null, null];
    try {
      close = await once(child, 'close');
    } catch (error) {
      spawnError ??= error;
    }
    if (stopped) throw new UsageError(`Target workflow modules in ${modulesDir} ${stopped}.`);
    if (spawnError) throw new UsageError(`Cannot load target workflow modules in ${modulesDir}: ${spawnError.message}`);
    const [code, exitSignal] = close;
    if (code !== 0) {
      const detail = stderr.trim().split('\n').find(Boolean) ?? stdout.trim().split('\n').find(Boolean)
        ?? (exitSignal ? `module probe terminated by ${exitSignal}` : `module probe exited ${code}`);
      throw new UsageError(`Target workflow modules in ${modulesDir} are incompatible with this harness: ${sanitizeFailure(detail, redactions)}`);
    }
    loaded = true;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', interrupt);
    if (!loaded && child?.pid) killGroup(child.pid);
    rmSync(sandbox, { recursive: true, force: true });
  }
}
