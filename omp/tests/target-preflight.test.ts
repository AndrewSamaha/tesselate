import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const checkScript = join(root, "scripts/check-recovery.mjs");
const sandboxModule = join(root, "scripts/recovery-sandbox.mjs");
const work = mkdtempSync(join(tmpdir(), "tesselate-probe-test-"));
const callerCwd = process.cwd();
const callerHome = homedir();
const marker = `preflight-${randomUUID()}`;
const sentinelEnvironment = {
  TESSELATE_PREFLIGHT_SENTINEL: "harmless-sentinel",
  ANTHROPIC_API_KEY: "harmless-sentinel",
  TESSELATE_CORRECTION_URL: "http://127.0.0.1:9/private",
  NODE_OPTIONS: "--no-warnings",
};

function target(name: string, tesselate: string | null) {
  const dir = join(work, name);
  const modules = join(dir, "omp");
  mkdirSync(modules, { recursive: true });
  writeFileSync(join(modules, "workflow.ts"), `export const origin = "target";\n`);
  writeFileSync(join(modules, "roles.ts"), "");
  if (tesselate !== null) writeFileSync(join(modules, "tesselate.ts"), tesselate);
  mkdirSync(join(dir, "target/debug"), { recursive: true });
  writeFileSync(join(dir, "target/debug/tesselate"), "");
  chmodSync(join(dir, "target/debug/tesselate"), 0o755);
  return { root: dir, modules };
}

function runCheck(targetRoot: string) {
  return spawnSync("node", [checkScript, "response-auto", "--target", targetRoot], {
    encoding: "utf8", timeout: 20_000, env: { ...process.env, ...sentinelEnvironment },
  });
}

// The driver runs the probe API under Node so the test can shorten the timeout
// and abort a hung import without waiting for the production 15-second bound.
const driver = `
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { preflightTargetModules } from ${JSON.stringify(pathToFileURL(sandboxModule).href)};
const [modulesDir, timeoutMs, mode, observation] = process.argv.slice(1);
const controller = new AbortController();
try {
  const run = preflightTargetModules(modulesDir, ["startFeature", "workflowRecord", "isRunId"], {
    timeoutMs: Number(timeoutMs), signal: controller.signal,
  });
  if (mode === "abort") {
    for (let index = 0; index < 300 && !existsSync(observation); index++) await delay(10);
    controller.abort("test interruption");
  }
  await run;
} catch (error) {
  console.error(String(error?.message ?? error));
  process.exit(error?.constructor?.name === "UsageError" ? 2 : 1);
}
`;

function runPreflight(modulesDir: string, mode: string, timeoutMs: number, observation = "") {
  return spawnSync("node", ["--experimental-strip-types", "--input-type=module", "--eval", driver,
    modulesDir, String(timeoutMs), mode, observation], {
    encoding: "utf8", timeout: 20_000, env: { ...process.env, ...sentinelEnvironment },
  });
}

function hangingModule(observation: string) {
  return `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(observation)}, JSON.stringify({ cwd: process.cwd() }));
setInterval(() => {}, 1_000);
await new Promise(() => {});
`;
}

try {
  // A successful probe gets a disposable cwd, home and environment. Relative and
  // home writes land in that sandbox, and the sandbox is removed afterwards.
  const observationFile = join(work, "success.json");
  const success = target("success", `
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { origin } from "./workflow.ts";
writeFileSync(${JSON.stringify(observationFile)}, JSON.stringify({
  origin,
  cwd: process.cwd(),
  home: homedir(),
  private: process.env.TESSELATE_PREFLIGHT_SENTINEL ?? null,
  apiKey: process.env.ANTHROPIC_API_KEY ?? null,
  correctionUrl: process.env.TESSELATE_CORRECTION_URL ?? null,
  nodeOptions: process.env.NODE_OPTIONS ?? null,
}));
writeFileSync(${JSON.stringify(marker)} + ".relative", "x");
writeFileSync(homedir() + "/" + ${JSON.stringify(marker)} + ".home", "x");
export const startFeature = () => {};
export const workflowRecord = () => {};
export const isRunId = () => true;
`);
  const successRun = runPreflight(success.modules, "load", 5_000);
  assert.equal(successRun.status, 0, successRun.stderr);
  const observed = JSON.parse(readFileSync(observationFile, "utf8"));
  assert.equal(observed.origin, "target", "the probe loads the target's own workflow module");
  assert.notEqual(observed.cwd, callerCwd, "the probe does not run in the invoking checkout");
  assert.notEqual(observed.home, callerHome, "the probe does not run in the caller's home");
  assert.equal(observed.private, null, "private target sentinels are not inherited");
  assert.equal(observed.apiKey, null, "provider credentials are not inherited");
  assert.equal(observed.correctionUrl, null, "provider settings are not inherited");
  assert.equal(observed.nodeOptions, null, "runtime injection variables are not inherited");
  assert.equal(existsSync(join(callerCwd, `${marker}.relative`)), false, "relative writes stay out of the invoking checkout");
  assert.equal(existsSync(join(callerHome, `${marker}.home`)), false, "home writes stay out of the caller's home");
  assert.equal(existsSync(observed.cwd), false, "the probe sandbox is removed after success");

  // A missing module is a prerequisite failure, not a fallback to the invoking checkout.
  const missingModule = target("missing-module", null);
  const missingModuleRun = runCheck(missingModule.root);
  assert.equal(missingModuleRun.status, 2, missingModuleRun.stderr);
  assert.match(missingModuleRun.stderr, /Missing workflow module in .*tesselate\.ts/);

  // A module that cannot supply the selection's hooks is incompatible.
  const missingHook = target("missing-hook", `
export const startFeature = () => {};
export const workflowRecord = () => {};
export const isRunId = () => true;
`);
  const missingHookRun = runCheck(missingHook.root);
  assert.equal(missingHookRun.status, 2, missingHookRun.stderr);
  assert.match(missingHookRun.stderr, /missing workflow hooks: .*workflowStatus/);

  // A failed import reports a sanitized, actionable error and removes its sandbox.
  const failedObservation = join(work, "failed.json");
  const failedImport = target("failed-import", `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(failedObservation)}, JSON.stringify({ cwd: process.cwd() }));
throw new Error("preflight sentinel import failure at " + process.cwd());
`);
  const failedImportRun = runCheck(failedImport.root);
  assert.equal(failedImportRun.status, 2, failedImportRun.stderr);
  assert.match(failedImportRun.stderr, /preflight sentinel import failure/);
  assert.match(failedImportRun.stderr, /<sandbox>/);
  assert.doesNotMatch(failedImportRun.stderr, /tesselate-preflight-/);
  const failed = JSON.parse(readFileSync(failedObservation, "utf8"));
  assert.equal(existsSync(failed.cwd), false, "the probe sandbox is removed after a failed import");

  // A hung import is bounded and its sandbox is removed.
  const timeoutObservation = join(work, "timeout.json");
  const timeoutTarget = target("timeout", hangingModule(timeoutObservation));
  const timeoutRun = runPreflight(timeoutTarget.modules, "load", 500, timeoutObservation);
  assert.equal(timeoutRun.status, 2, timeoutRun.stderr);
  assert.match(timeoutRun.stderr, /did not finish loading within 500 ms/);
  const timedOut = JSON.parse(readFileSync(timeoutObservation, "utf8"));
  assert.equal(existsSync(timedOut.cwd), false, "the probe sandbox is removed after a timeout");

  // Interruption is also bounded and cleans up.
  const abortObservation = join(work, "abort.json");
  const abortTarget = target("abort", hangingModule(abortObservation));
  const abortRun = runPreflight(abortTarget.modules, "abort", 5_000, abortObservation);
  assert.equal(abortRun.status, 2, abortRun.stderr);
  assert.match(abortRun.stderr, /was interrupted before it completed/);
  const interrupted = JSON.parse(readFileSync(abortObservation, "utf8"));
  assert.equal(existsSync(interrupted.cwd), false, "the probe sandbox is removed after an interruption");

  console.log("PASS target preflight: shared sandbox, environment allowlist, bounded failures and cleanup");
} finally {
  rmSync(work, { recursive: true, force: true });
}
