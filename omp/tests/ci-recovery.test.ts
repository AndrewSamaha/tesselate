import assert from "node:assert/strict";
import { aggregateRuns } from "../../scripts/compare-recovery.mjs";
import {
  caseCoverageProblems,
  classifySelection,
  negativeControlProblems,
  pairCoverageProblems,
} from "../../scripts/ci-recovery.mjs";
import { buildCaseRecord } from "../../scripts/recovery-report.mjs";

const identity = {
  revision: "a".repeat(40),
  fixture_sha256: "b".repeat(64),
  fixture_files_sha256: { "omp/tesselate.test.ts": "c".repeat(64) },
  binary_sha256: "d".repeat(64),
  workflow_modules_sha256: "e".repeat(64),
  node_version: "v24.10.0",
  runtime: { node: "v24.10.0", platform: "linux", arch: "x64" },
};
const redactions = {
  checkout: "/checkout/tesselate",
  target: "/checkout/tesselate",
  tmpRoot: "/tmp",
};
const final = {
  point: "final",
  fixture: "sample",
  workflow_state: "done",
  coder_launches: 1,
  full_reviewer_launches: 2,
  coding_attempts: 1,
  review_rounds: 1,
  admitted_verdicts: 2,
  correction_calls_reserved: 0,
  mock_provider_calls: null,
};
const sample = buildCaseRecord({
  caseName: "sample",
  identity,
  passed: true,
  elapsedMs: 10,
  expectedOutcome: "done",
  observations: [final],
  requiredObservations: [],
  redactions,
});
const sides = {
  baseline: { path: "/checkout/target", command: ["node", "check-recovery.mjs"] },
  candidate: { path: "/checkout/target", command: ["node", "check-recovery.mjs"] },
};
const run = { target: "/checkout/target", exit_code: 0, signal: null, error: null, records: [sample], parse_errors: [] };
const [pair] = aggregateRuns({
  selectedCases: ["sample"],
  runs: { baseline: [run], candidate: [run] },
  trials: 1,
  order: ["baseline-first"],
  elapsedMs: 10,
  sides,
  compareCommand: ["node", "compare-recovery.mjs"],
});

// Coordinator, workflow, harness, report, fixture and oracle changes widen the
// selection. Documentation-only changes keep the local quick pair.
assert.equal(classifySelection(["docs/simulation-and-benchmarking-spec.md"]).selection, "quick");
for (const file of [
  "src/lib.rs",
  "tests/f11_e2e.rs",
  "Cargo.lock",
  "omp/workflow.ts",
  "omp/tests/fixtures/worker.cjs",
  "scripts/recovery-report.mjs",
  ".github/workflows/recovery-check.yml",
]) {
  assert.equal(classifySelection([file]).selection, "extended", file);
}
assert.equal(classifySelection(["src/lib.rs"], "quick").selection, "quick");
assert.equal(classifySelection(["docs/spec.md"], "extended").selection, "extended");
assert.throws(() => classifySelection([], "unknown"), /Unknown selection mode/);

const registry = new Map();
registry.set("sample", { group: null, expect: "done" });
assert.deepEqual(caseCoverageProblems([sample], ["sample"], registry), []);
assert.match(caseCoverageProblems([], ["sample"], registry)[0], /missing case record/);
assert.match(caseCoverageProblems([sample, sample], ["sample"], registry)[0], /duplicate case records/);
assert.ok(caseCoverageProblems([sample], ["other"], registry).some(problem => problem.includes("unexpected case record")));

assert.equal(pair.status, "parity");
assert.deepEqual(pairCoverageProblems([pair], ["sample"]), []);
assert.match(pairCoverageProblems([], ["sample"])[0], /missing case record/);
const changedIdentity = structuredClone(pair);
changedIdentity.identities.candidate.workflow_modules_sha256 = "f".repeat(64);
assert.ok(pairCoverageProblems([changedIdentity], ["sample"]).some(problem => problem.includes("workflow_modules_sha256")));
const falseSavings = structuredClone(pair);
falseSavings.comparison.work.savings.claimed = true;
assert.ok(pairCoverageProblems([falseSavings], ["sample"]).some(problem => problem.includes("claimed savings")));

// The negative controls must be rejected by the same validators used on saved
// reports, and missing-case coverage must fail rather than pass silently.
assert.deepEqual(negativeControlProblems([sample], [pair], { expectedCases: ["sample"] }), []);

console.log("PASS CI recovery selection, coverage and negative controls");
