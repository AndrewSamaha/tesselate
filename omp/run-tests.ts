// Runs every Tesselate workflow smoke suite against the local binary.
// Requires Bun: the OMP harness reads .tesselate.toml with Bun.TOML.
// Usage: bun omp/run-tests.ts [case]   (no argument runs all cases)
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runBitwarsScale, runComparisonSmoke, runReasoningSmoke, runSmoke, runWorkflowSmoke } from "./tesselate.test.ts";

if (!(globalThis as { Bun?: unknown }).Bun) {
  console.error("Run this suite with Bun (https://bun.sh): bun omp/run-tests.ts");
  process.exit(2);
}

// Controller fixtures run only in their temporary coordinator/Git roots, not as live worker operations.
delete process.env.TESSELATE_WORKER;

const binary = join(dirname(fileURLToPath(import.meta.url)), "..", "target", "debug", "tesselate");
const cases: Array<[string, () => Promise<void>]> = [
  ["reasoning-bitwars-scale", () => runBitwarsScale(binary)],
  ["reasoning-scoped-recheck", () => runReasoningSmoke(binary,2,false,false,false,"scoped-recheck")],
  ["reasoning-response-bound", () => runReasoningSmoke(binary,2,false,false,false,"response-bound")],
  ["reasoning-delegated-policy", () => runReasoningSmoke(binary,2,false,false,false,"delegated-policy")],
  ["reasoning-resume-malformed-bound", () => runReasoningSmoke(binary,2,false,false,false,"resume-malformed-bound")],
  ["reasoning-resume-malformed-recovery", () => runReasoningSmoke(binary,2,false,false,false,"resume-malformed-recovery")],
  ["reasoning-resume-auto-recovery", () => runReasoningSmoke(binary,2,false,false,false,"resume-auto-recovery")],
  ["reasoning-resume-reconciliation", () => runReasoningSmoke(binary,2,false,false,false,"resume-reconciliation")],
  ["reasoning-resume-pending-checkpoints", () => runReasoningSmoke(binary,2,false,false,false,"resume-pending-checkpoints")],
  ["reasoning-default-worker-deadline", () => runReasoningSmoke(binary,1,false,false,false,"default-worker-deadline")],
  ["reasoning-readiness-reassessment", () => runReasoningSmoke(binary,2,false,false,false,"readiness-reassessment")],
  ["reasoning-driver-repair", () => runReasoningSmoke(binary,2,false,false,false,"driver-repair")],
  ["reasoning-correction-dispatch", () => runReasoningSmoke(binary,2,false,false,false,"correction-dispatch")],
  ["reasoning-checkpoint-recovery", () => runReasoningSmoke(binary,2,false,false,false,"checkpoint-recovery")],
  ["reasoning-shared-regression", () => runReasoningSmoke(binary,2,false,false,false,"shared-regression")],
  ["reasoning-shared-regression-crash", () => runReasoningSmoke(binary,2,false,false,false,"shared-regression-crash")],
  ["reasoning-shared-regression-legacy", () => runReasoningSmoke(binary,2,false,false,false,"shared-regression-legacy")],
  ["reasoning-shared-regression-partial", () => runReasoningSmoke(binary,2,false,false,false,"shared-regression-partial")],
  ["reasoning-crash-brief-pin", () => runReasoningSmoke(binary,2,false,false,false,"crash-brief-pin")],
  ["reasoning-correction-dispatch-crash", () => runReasoningSmoke(binary,2,false,false,false,"crash-correction-dispatch")],
  ["reasoning-freehand-correction-dispatch", () => runReasoningSmoke(binary,2,false,true,false,"correction-dispatch")],
  ["stock-unknown", () => runReasoningSmoke(binary,2,false,false,false,"stock-unknown")],
  ["stock-guidance", () => runReasoningSmoke(binary,2,false,false,false,"stock-guidance")],
  ["stock-cancel", () => runReasoningSmoke(binary,2,false,false,false,"stock-cancel")],
  ["stock-narrow-retry", () => runReasoningSmoke(binary,2,false,false,false,"stock-narrow-retry")],
  ["stock-squad", () => runReasoningSmoke(binary,2,false,false,false,"stock-squad")],
  ["stock-mismatched-ack", () => runReasoningSmoke(binary,2,false,false,false,"stock-mismatched-ack")],
  ["reasoning-oracle-defect-revision", () => runReasoningSmoke(binary,2,false,false,false,"oracle-defect-revision")],
  ["reasoning-oracle-correct", () => runReasoningSmoke(binary,2,false,false,false,"oracle-correct")],
  ["reasoning-oracle-missed-defect", () => runReasoningSmoke(binary,2,false,false,false,"oracle-missed-defect")],
  ["reasoning-oracle-validation-blocks", () => runReasoningSmoke(binary,2,false,false,false,"oracle-validation-blocks")],
  ["reasoning-happy-path", () => runReasoningSmoke(binary,2,false,false,false,"happy-path")],
  ["reasoning-fixture-repair", () => runReasoningSmoke(binary,2,false,false,false,"fixture-repair")],
  ["reasoning-fixture-ambiguity", () => runReasoningSmoke(binary,2,false,false,false,"fixture-ambiguity")],
  ["reasoning-public-status", () => runReasoningSmoke(binary,2,false,false,false,"public-status")],
  ["reasoning-launcher-recovery", () => runReasoningSmoke(binary,2,false,true,false,"launcher-recovery")],
  ["reasoning-crash-validation-reservation", () => runReasoningSmoke(binary,2,false,false,false,"crash-validation-reservation")],
  ["reasoning-review-policy", () => runReasoningSmoke(binary,2,false,false,false,"review-policy")],
  ["reasoning-alternative-groups", () => runReasoningSmoke(binary,2,false,false,false,"alternative-groups")],
  ["reasoning-alternative", () => runReasoningSmoke(binary,2,false,false,false,"alternative")],
  ["reasoning-crash-validation-live", () => runReasoningSmoke(binary,2,false,false,false,"crash-validation-live")],
  ["reasoning-crash-terminal-failure", () => runReasoningSmoke(binary,1,false,false,false,"crash-terminal-failure")],
  ["reasoning-probe-assertion", () => runReasoningSmoke(binary,2,false,false,false,"probe-assertion")],
  ["reasoning-probe-build-failure", () => runReasoningSmoke(binary,2,false,false,false,"probe-build-failure")],
  ["reasoning-probe-always-passes", () => runReasoningSmoke(binary,2,false,false,false,"probe-always-passes")],
  ["reasoning-new-regression", () => runReasoningSmoke(binary,2,false,false,false,"new-regression")],
  ["reasoning-cross-round", () => runReasoningSmoke(binary,2,false,false,false,"cross-round")],
  ["reasoning-two-corrections", () => runReasoningSmoke(binary,2,false,false,false,"two-corrections")],
  ["reasoning-adopt-verification", () => runReasoningSmoke(binary,2,false,false,false,"adopt-verification")],
  ["reasoning-global-stop", () => runReasoningSmoke(binary,2,false,false,false,"global-stop")],
  ["reasoning-crash-launch-commit", () => runReasoningSmoke(binary,2,false,false,false,"crash-launch-commit")],
  ["reasoning-crash-reservation-commit", () => runReasoningSmoke(binary,1,false,false,false,"crash-reservation-commit")],
  ["reasoning-crash-terminal-projection", () => runReasoningSmoke(binary,2,false,false,false,"crash-terminal-projection")],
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
  ["reasoning-retrieval-notes", () => runReasoningSmoke(binary,2,false,false,false,"retrieval-notes")],
  ["reasoning-freehand-retrieval", () => runReasoningSmoke(binary,2,false,true,false,"retrieval-notes")],
  ["reasoning-retrieval-repeat", () => runReasoningSmoke(binary,2,false,false,false,"retrieval-repeat")],
  ["reasoning-timeout", () => runReasoningSmoke(binary,2,false,false,false,"timeout")],
  ["reasoning-timeout-handoff", () => runReasoningSmoke(binary,2,false,false,false,"timeout-handoff")],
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
