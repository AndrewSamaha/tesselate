// Runs every Tesselate workflow smoke suite against the local binary.
// Requires Bun: the OMP harness reads .tesselate.toml with Bun.TOML.
// Usage: bun omp/run-tests.ts [case]   (no argument runs all cases)
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runComparisonSmoke, runReasoningSmoke, runSmoke, runWorkflowSmoke } from "./tesselate.test.ts";

if (!(globalThis as { Bun?: unknown }).Bun) {
  console.error("Run this suite with Bun (https://bun.sh): bun omp/run-tests.ts");
  process.exit(2);
}

// Controller fixtures run only in their temporary coordinator/Git roots, not as live worker operations.
delete process.env.TESSELATE_WORKER;

const binary = join(dirname(fileURLToPath(import.meta.url)), "..", "target", "debug", "tesselate");
const cases: Array<[string, () => Promise<void>]> = [
  ["reasoning-adopt-decline", () => runReasoningSmoke(binary,2,false,false,false,"adopt-decline")],
  ["reasoning-clarification", () => runReasoningSmoke(binary,2,false,false,false,"clarification")],
  ["reasoning-crash-reserve", () => runReasoningSmoke(binary,2,false,false,false,"crash-reserve")],
  ["reasoning-crash-final-ack", () => runReasoningSmoke(binary,2,false,false,false,"crash-final-ack")],
  ["reasoning-crash-disposition", () => runReasoningSmoke(binary,2,false,false,false,"crash-disposition")],
  ["reasoning-crash-validation", () => runReasoningSmoke(binary,2,false,false,false,"crash-validation")],
  ["reasoning-crash-complete", () => runReasoningSmoke(binary,2,false,false,false,"crash-complete")],
  ["reasoning-crash-ack", () => runReasoningSmoke(binary,2,false,false,false,"crash-ack")],
  ["reasoning-crash-apply", () => runReasoningSmoke(binary,2,false,false,false,"crash-apply")],
  ["reasoning-crash-review", () => runReasoningSmoke(binary,1,false,false,false,"crash-review")],
  ["reasoning-soft", () => runReasoningSmoke(binary,2,false,false,false,"soft")],
  ["reasoning-retrieval", () => runReasoningSmoke(binary,2,false,false,false,"retrieval")],
  ["reasoning-timeout", () => runReasoningSmoke(binary,2,false,false,false,"timeout")],
  ["reasoning-final-only", () => runReasoningSmoke(binary,2,false,false,false,"final-only")],
  ["reasoning-phase", () => runReasoningSmoke(binary,2,false,false,false,"phase")],
  ["reasoning-adopt", () => runReasoningSmoke(binary,2,false,false,false,"adopt")],
  ["reasoning-human", () => runReasoningSmoke(binary, 2, false, false, true)],
  ["reasoning-detached", () => runReasoningSmoke(binary, 2, false, true)],
  ["reasoning", () => runReasoningSmoke(binary)],
  ["reasoning-serial", () => runReasoningSmoke(binary, 1)],
  ["reasoning-missing-ack", () => runReasoningSmoke(binary, 2, true)],
  ["smoke", () => runSmoke()],
  ["smoke-trailing", () => runSmoke(false, true)],
  ["smoke-retry", () => runSmoke(false, false, true)],
  ["smoke-repair", () => runSmoke(false, false, false, "", true)],
  ["smoke-blockux", () => runSmoke(false, false, false, "", false, true)],
  ["comparison", () => runComparisonSmoke(binary)],
  ["comparison-rejectA", () => runComparisonSmoke(binary, true)],
  ["workflow", () => runWorkflowSmoke(binary)],
];

const only = process.argv[2];
if (only && !cases.some(([name]) => name === only)) {
  console.error(`Unknown case ${only}. Cases: ${cases.map(([name]) => name).join(", ")}`);
  process.exit(2);
}
let failed = 0;
for (const [name, run] of cases) {
  if (only && name !== only) continue;
  const started = Date.now();
  try {
    await run();
    console.log(`PASS ${name} (${Date.now() - started}ms)`);
  } catch (error) {
    failed++;
    console.error(`FAIL ${name}:`, error);
  }
}
process.exit(failed ? 1 : 0);
