#!/usr/bin/env node
// Focused, reproducible check for attempt-clock reminders on both stock
// harnesses. Each case runs in its own temporary HOME/workspace, uses scripted
// providers or a real local shell, and never calls a live model.
//
//   node scripts/check-deadline-reminders.mjs
//   node scripts/check-deadline-reminders.mjs omp
//
// The two model-visible cases need their stock harness installed (`omp` or
// Freehand 0.1.4) and report SKIP otherwise; the policy and wrapper cases
// always run.
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cases = [
  ["policy", ["bun", "omp/tests/deadline-reminder.test.ts"]],
  ["freehand-wrapper", ["bun", "omp/tests/deadline-shim.test.ts"]],
  ["omp-model", ["bun", "omp/tests/deadline-omp-headless.test.ts"]],
  ["freehand-model", ["bun", "omp/tests/deadline-freehand-headless.test.ts"]],
];
const only = process.argv[2];
if (only && !cases.some(([name]) => name === only)) {
  console.error(`Unknown case ${only}. Cases: ${cases.map(([name]) => name).join(", ")}`);
  process.exit(2);
}
let failed = 0;
for (const [name, command] of cases) {
  if (only && name !== only) continue;
  const started = Date.now();
  const result = spawnSync(command[0], command.slice(1), {
    cwd: root, encoding: "utf8", timeout: 120_000,
    env: { ...process.env, TESSELATE_FREEHAND_TEST: process.env.TESSELATE_FREEHAND_TEST ?? "1" },
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.stdout?.includes("SKIP ")) console.log(`SKIP ${name} (${Date.now() - started}ms)`);
  else if (result.status === 0) console.log(`PASS ${name} (${Date.now() - started}ms)`);
  else {
    failed++;
    console.error(`FAIL ${name} (${Date.now() - started}ms, status ${result.status}${result.signal ? `, ${result.signal}` : ""})`);
  }
}
process.exit(failed ? 1 : 0);
