import assert from "node:assert/strict";
import { buildCaseRecord } from "../../scripts/recovery-report.mjs";
import {
  COMPARISON_SCHEMA_VERSION,
  buildComparisonRecord,
  comparisonSummary,
  formatPairSummary,
  formatTiming,
  groupCaseRecords,
  parseCaseRecords,
  validateComparisonRecord,
} from "../../scripts/recovery-compare.mjs";

const identity = {
  revision: "a".repeat(40),
  fixture_sha256: "b".repeat(64),
  fixture_files_sha256: {
    "omp/tesselate.test.ts": "c".repeat(64),
    "omp/tests/fixtures/worker.cjs": "d".repeat(64),
  },
  binary_sha256: "e".repeat(64),
  workflow_modules_sha256: "f".repeat(64),
  node_version: "v24.22.1",
  runtime: { node: "v24.22.1", platform: "linux", arch: "x64" },
};
const redactions = {
  checkout: "/checkout/tesselate",
  target: "/checkout/target",
  tmpRoot: "/tmp",
};
const meta = { path: "/checkout/target", command: ["node", "check-recovery.mjs"], runs: [], error: null, parse_errors: [] };
const rerun = {
  baseline: ["node", "check-recovery.mjs", "sample", "--target", "/baseline", "--json"],
  candidate: ["node", "check-recovery.mjs", "sample", "--target", "/candidate", "--json"],
  compare: ["node", "compare-recovery.mjs"],
};

function record({
  name = "sample",
  final,
  expected = final?.recovery_outcome ?? final?.workflow_state ?? "done",
  passed = true,
  elapsedMs = 1_000,
  identityOverrides = {},
  observations,
  failure = null,
} = {}) {
  return buildCaseRecord({
    caseName: name,
    group: null,
    identity: { ...identity, ...identityOverrides },
    passed,
    elapsedMs,
    expectedOutcome: expected,
    observations: observations ?? (final ? [{ point: "final", fixture: name, ...final }] : []),
    redactions,
    failure,
  });
}

function compare(caseName, baselineTrials, candidateTrials, options = {}) {
  return buildComparisonRecord({
    caseName,
    baselineTrials,
    candidateTrials,
    baselineMeta: meta,
    candidateMeta: meta,
    rerun,
    order: ["baseline-first"],
    compareElapsedMs: 2_000,
    ...options,
  });
}

function assertNoSavingsClaim(pair) {
  assert.equal(pair.comparison.work.savings.eligible, false);
  assert.equal(pair.comparison.work.savings.claimed, false);
  const summary = formatPairSummary(pair);
  assert.match(summary, /savings none \(/);
  assert.doesNotMatch(summary, /savings claimed/);
  validateComparisonRecord(pair);
}

const working = {
  workflow_state: "done",
  validation_passed: true,
  validation_outcome: "passed",
  ready_checkpoint: true,
  oracle: "correct",
  oracle_evaluation: "pass",
  oracle_readiness: true,
  oracle_status: 0,
  coder_launches: 1,
  full_reviewer_launches: 2,
  coding_attempts: 1,
  review_rounds: 1,
  admitted_verdicts: 2,
  correction_calls_reserved: 0,
  mock_provider_calls: null,
  independent_reviewers: 2,
  final_passes: 2,
};

// Unchanged target: identical outcomes, validation, correctness and work are parity.
const parity = compare("sample", [record({ final: working })], [record({ final: working })]);
assert.equal(parity.schema_version, COMPARISON_SCHEMA_VERSION);
assert.equal(parity.status, "parity");
assert.equal(parity.passed, true);
assert.equal(parity.comparison.work.savings.eligible, true);
assert.equal(parity.comparison.work.savings.claimed, false);
assert.equal(parity.comparison.work.savings.reason, "no work difference");
assert.equal(parity.comparison.validation.regression, false);
assert.equal(parity.comparison.correctness.regression, false);
assert.equal(parity.timing.claim, "descriptive-only");
validateComparisonRecord(parity);

// Movers: the declared stop-to-admit change is not a savings claim and must keep unknown vs zero separate.
const stopped = {
  workflow_state: "stopped",
  recovery_outcome: "stopped",
  coder_launches: 1,
  full_reviewer_launches: 3,
  coding_attempts: 1,
  review_rounds: 1,
  admitted_verdicts: 2,
  correction_calls_reserved: 0,
  mock_provider_calls: 1,
  transport_blocker: "correction_transport_failed",
};
const admitted = {
  workflow_state: "stopped",
  recovery_outcome: "admitted",
  coder_launches: 1,
  full_reviewer_launches: 3,
  coding_attempts: 1,
  review_rounds: 1,
  admitted_verdicts: 3,
  correction_calls_reserved: 0,
  mock_provider_calls: 2,
  scripted_retry_authorizations: 1,
};
const movers = compare(
  "verdict-legacy-cap",
  [record({ name: "verdict-legacy-cap", final: stopped, expected: "stopped" })],
  [record({ name: "verdict-legacy-cap", final: admitted, expected: "admitted" })],
);
assert.equal(movers.status, "expected-change");
assert.equal(movers.passed, true);
assert.equal(movers.comparison.outcome.changed, true);
assert.equal(movers.comparison.outcome.expected_change, true);
assert.equal(movers.comparison.work.savings.eligible, false);
assert.equal(movers.comparison.work.savings.claimed, false);
assert.equal(movers.comparison.work.savings.reason, "observed outcome changed");
assert.equal(movers.comparison.work.metrics.mock_provider_calls.delta, 1);
assert.equal(movers.comparison.work.metrics.admitted_verdicts.delta, 1);
assert.equal(movers.comparison.work.metrics.scripted_retry_authorizations.delta, null);
assert.ok(movers.comparison.work.unknown.includes("scripted_retry_authorizations"));
validateComparisonRecord(movers);

// An earlier stop with less work and lost validation/readiness/correctness is not a savings claim.
const stoppedEarly = record({
  final: {
    workflow_state: "stopped",
    recovery_outcome: "stopped",
    coder_launches: 0,
    full_reviewer_launches: 0,
    coding_attempts: 0,
    review_rounds: 0,
    admitted_verdicts: 0,
    correction_calls_reserved: 0,
  },
  expected: "stopped",
});
const earlierStop = compare("sample", [record({ final: working })], [stoppedEarly]);
assert.equal(earlierStop.status, "regression");
assert.equal(earlierStop.passed, false);
assert.equal(earlierStop.comparison.work.savings.claimed, false);
assert.ok(earlierStop.problems.some(problem => problem.code === "validation-regression"));
assert.ok(earlierStop.problems.some(problem => problem.code === "readiness-regression"));
assert.ok(earlierStop.problems.some(problem => problem.code === "correctness-regression"));
validateComparisonRecord(earlierStop);

// A candidate that misses the same expectation is an unexpected result, not an improvement.
const failedCandidate = record({
  final: { ...stopped, workflow_state: "stopped" },
  expected: "done",
  passed: false,
  failure: { kind: "outcome", detail: "fixture did not reach expected outcome: done (observed stopped)" },
});
const unexpected = compare("sample", [record({ final: working })], [failedCandidate]);
assert.equal(unexpected.status, "regression");
assert.equal(unexpected.passed, false);
assert.ok(unexpected.problems.some(problem => problem.code === "unexpected-result"));
assert.ok(unexpected.problems.some(problem => problem.code === "unexpected-outcome-change"));
assert.equal(unexpected.comparison.work.savings.claimed, false);

// Different fixture identities cannot be compared, even when outcomes look better.
const wrongIdentity = record({
  final: working,
  identityOverrides: { fixture_sha256: "9".repeat(64) },
});
const mismatched = compare("sample", [record({ final: working })], [wrongIdentity]);
assert.equal(mismatched.status, "invalid");
assert.ok(mismatched.problems.some(problem => problem.code === "fixture-identity-mismatch"));
assert.equal(mismatched.comparison.work.savings.claimed, false);

// Missing side evidence keeps the available side and fails closed.
const missingSide = compare("sample", [record({ final: working })], []);
assert.equal(missingSide.status, "invalid");
assert.equal(missingSide.passed, false);
assert.equal(missingSide.comparison.work.savings.eligible, false);
assert.equal(missingSide.comparison.work.savings.claimed, false);
assert.ok(missingSide.problems.some(problem => problem.code === "missing-side"));
assert.equal(missingSide.sides.baseline.trials.length, 1);
assert.equal(missingSide.sides.candidate.trials.length, 0);
assert.equal(missingSide.timing.claim, "none");
validateComparisonRecord(missingSide);

const bothMissing = compare("sample", [], []);
assert.equal(bothMissing.status, "invalid");
assert.equal(bothMissing.timing.claim, "none");
assert.equal(bothMissing.fixture_sha256, null);
validateComparisonRecord(bothMissing);

const unevenTrials = compare("sample", [record({ final: working }), record({ final: working })], [record({ final: working })]);
assert.equal(unevenTrials.status, "invalid");
assert.ok(unevenTrials.problems.some(problem => problem.code === "trial-count-mismatch"));

// Fewer known launches for the same outcome is the only shape that claims savings.
const cheaper = record({ final: { ...working, full_reviewer_launches: 1 } });
const savings = compare("sample", [record({ final: { ...working, full_reviewer_launches: 3 } })], [cheaper]);
assert.equal(savings.status, "parity");
assert.equal(savings.comparison.work.savings.eligible, true);
assert.equal(savings.comparison.work.savings.claimed, true);
assert.deepEqual(savings.comparison.work.reduced, ["reviewer_launches"]);
assert.match(formatPairSummary(savings), /savings claimed: reviewer_launches/);
validateComparisonRecord(savings);

// A null counter is unknown, never zero, and blocks an overall savings claim.
const zeroWork = record({ final: { ...working, mock_provider_calls: 0 } });
const unknownWork = record({ final: { ...working, mock_provider_calls: null } });
const unknown = compare("sample", [zeroWork], [unknownWork]);
assert.equal(unknown.comparison.work.metrics.mock_provider_calls.baseline, 0);
assert.equal(unknown.comparison.work.metrics.mock_provider_calls.candidate, null);
assert.equal(unknown.comparison.work.metrics.mock_provider_calls.delta, null);
assert.ok(unknown.comparison.work.unknown.includes("mock_provider_calls"));
assert.equal(unknown.comparison.work.savings.claimed, false);
assert.match(unknown.comparison.work.savings.reason, /unknown work counts/);
validateComparisonRecord(unknown);

// False readiness is a finding on either side, not a candidate improvement.
const falseReady = {
  ...working,
  oracle: "incorrect",
  oracle_evaluation: "fail",
  oracle_readiness: true,
  oracle_status: 1,
};
const falseReadiness = compare("sample", [record({ final: falseReady })], [record({ final: falseReady })]);
assert.equal(falseReadiness.status, "parity");
assert.equal(falseReadiness.passed, true);
assert.equal(falseReadiness.comparison.correctness.findings.length, 2);
assert.match(formatPairSummary(falseReadiness), /independent oracle judged incorrect/);
validateComparisonRecord(falseReadiness);

// A candidate that loses correctness where the baseline had it is a regression, not a speedup.
const lostCorrectness = compare("sample", [record({ final: working })], [record({ final: falseReady })]);
assert.equal(lostCorrectness.status, "regression");
assert.equal(lostCorrectness.passed, false);
assert.ok(lostCorrectness.problems.some(problem => problem.code === "correctness-regression"));
assert.equal(lostCorrectness.comparison.work.savings.claimed, false);

// The pair verdict is authoritative: a cheaper candidate cannot claim savings
// when the comparison is invalid or has lost evidence.
const cheaperWork = { ...working, full_reviewer_launches: 1 };
const cheaperCandidate = overrides => record({ final: { ...cheaperWork, ...overrides } });

const cheaperMismatch = compare("sample", [record({ final: working })], [record({
  final: cheaperWork,
  identityOverrides: { fixture_sha256: "9".repeat(64) },
})]);
assertNoSavingsClaim(cheaperMismatch);
assert.equal(cheaperMismatch.status, "invalid");
assert.equal(cheaperMismatch.comparison.work.metrics.reviewer_launches.delta, -1);
assert.equal(cheaperMismatch.comparison.work.savings.reason, "pair is invalid: fixture-identity-mismatch");
assert.match(formatPairSummary(cheaperMismatch), /savings none \(pair is invalid: fixture-identity-mismatch\)/);
assert.match(formatPairSummary(cheaperMismatch), /fixture_sha256 differs between sides/);

const cheaperLostValidation = compare(
  "sample",
  [record({ final: working })],
  [cheaperCandidate({ validation_passed: false, validation_outcome: "failed" })],
);
assertNoSavingsClaim(cheaperLostValidation);
assert.equal(cheaperLostValidation.status, "regression");
assert.equal(cheaperLostValidation.comparison.work.metrics.reviewer_launches.delta, -1);
assert.equal(cheaperLostValidation.comparison.work.savings.reason, "pair regressed: validation-regression");
assert.match(formatPairSummary(cheaperLostValidation), /savings none \(pair regressed: validation-regression\)/);

const cheaperLostReadiness = compare(
  "sample",
  [record({ final: working })],
  [cheaperCandidate({ ready_checkpoint: false })],
);
assertNoSavingsClaim(cheaperLostReadiness);
assert.equal(cheaperLostReadiness.status, "regression");
assert.equal(cheaperLostReadiness.comparison.work.metrics.reviewer_launches.delta, -1);
assert.equal(cheaperLostReadiness.comparison.work.savings.reason, "pair regressed: readiness-regression");
assert.match(formatPairSummary(cheaperLostReadiness), /savings none \(pair regressed: readiness-regression\)/);

const cheaperLostCorrectness = compare(
  "sample",
  [record({ final: working })],
  [cheaperCandidate({ oracle: "incorrect", oracle_evaluation: "fail" })],
);
assertNoSavingsClaim(cheaperLostCorrectness);
assert.equal(cheaperLostCorrectness.status, "regression");
assert.equal(cheaperLostCorrectness.comparison.work.metrics.reviewer_launches.delta, -1);
assert.equal(cheaperLostCorrectness.comparison.work.savings.reason, "pair regressed: correctness-regression");
assert.match(formatPairSummary(cheaperLostCorrectness), /savings none \(pair regressed: correctness-regression\)/);

const cheaperRunFailure = compare("sample", [record({ final: working })], [cheaperCandidate()], {
  problems: [{
    code: "side-command-failed",
    severity: "fatal",
    side: "candidate",
    detail: "candidate side could not run",
  }],
});
assertNoSavingsClaim(cheaperRunFailure);
assert.equal(cheaperRunFailure.status, "invalid");
assert.equal(cheaperRunFailure.comparison.work.metrics.reviewer_launches.delta, -1);
assert.equal(cheaperRunFailure.comparison.work.savings.reason, "pair is invalid: side-command-failed");
assert.match(formatPairSummary(cheaperRunFailure), /savings none \(pair is invalid: side-command-failed\)/);
assert.match(formatPairSummary(cheaperRunFailure), /problem: candidate side could not run/);

// Repeated paired trials report sample count and variability without inventing a speed claim.
const baselineTrials = [record({ final: working, elapsedMs: 100 }), record({ final: working, elapsedMs: 110 })];
const candidateTrials = [record({ final: working, elapsedMs: 120 }), record({ final: working, elapsedMs: 130 })];
const repeated = compare("sample", baselineTrials, candidateTrials, {
  order: ["baseline-first", "candidate-first"],
});
assert.equal(repeated.timing.trials, 2);
assert.equal(repeated.timing.claim, "paired-samples-descriptive");
assert.deepEqual(repeated.timing.baseline.samples_ms, [100, 110]);
assert.equal(repeated.timing.baseline.range_ms, 10);
assert.equal(repeated.timing.delta_median_ms, 20);
assert.equal(repeated.sides.baseline.trials.length, 2);
validateComparisonRecord(repeated);

// Multi-trial work uses corresponding pairs, never only the first trial. A
// cheaper first trial followed by a costlier one cannot claim savings.
const expensivelyPaired = [
  record({ final: { ...working, full_reviewer_launches: 3 } }),
  record({ final: { ...working, full_reviewer_launches: 3 } }),
];
const cheaperThenCostlier = compare("sample", expensivelyPaired, [
  record({ final: { ...working, full_reviewer_launches: 1 } }),
  record({ final: { ...working, full_reviewer_launches: 4 } }),
], { order: ["baseline-first", "candidate-first"] });
assert.equal(cheaperThenCostlier.status, "parity");
assert.equal(cheaperThenCostlier.comparison.work.pairs, 2);
assert.equal(cheaperThenCostlier.comparison.work.trials.length, 2);
assert.equal(cheaperThenCostlier.comparison.work.metrics.reviewer_launches.baseline, 6);
assert.equal(cheaperThenCostlier.comparison.work.metrics.reviewer_launches.candidate, 5);
assert.deepEqual(cheaperThenCostlier.comparison.work.reduced, []);
assert.deepEqual(cheaperThenCostlier.comparison.work.increased, ["reviewer_launches"]);
assert.deepEqual(cheaperThenCostlier.comparison.work.varied, ["reviewer_launches"]);
assert.deepEqual(cheaperThenCostlier.comparison.work.contradictory, ["reviewer_launches"]);
assert.equal(cheaperThenCostlier.comparison.work.savings.claimed, false);
assert.equal(cheaperThenCostlier.comparison.work.savings.reason, "inconsistent work evidence: reviewer_launches");
assert.match(formatPairSummary(cheaperThenCostlier), /trial deltas -2, 1/);
assert.match(formatPairSummary(cheaperThenCostlier), /varied/);
assert.match(formatPairSummary(cheaperThenCostlier), /increased/);
assert.match(formatPairSummary(cheaperThenCostlier), /inconsistent: reviewer/);
validateComparisonRecord(cheaperThenCostlier);

// Running the candidate first in each pair changes neither the pair selection
// nor the work verdict.
const alternatedOrder = compare("sample", expensivelyPaired, [
  record({ final: { ...working, full_reviewer_launches: 1 } }),
  record({ final: { ...working, full_reviewer_launches: 4 } }),
], { order: ["candidate-first", "baseline-first"] });
for (const key of ["reduced", "increased", "unknown", "inapplicable", "varied", "contradictory"]) {
  assert.deepEqual(alternatedOrder.comparison.work[key], cheaperThenCostlier.comparison.work[key]);
}
assert.equal(alternatedOrder.comparison.work.savings.reason,
  cheaperThenCostlier.comparison.work.savings.reason);
assert.deepEqual(alternatedOrder.timing.order, ["candidate-first", "baseline-first"]);
assert.equal(alternatedOrder.timing.claim, "paired-samples-descriptive");
assert.match(formatTiming(alternatedOrder), /median over 2 paired trials/);
validateComparisonRecord(alternatedOrder);

// Reordering complete pairs changes evidence order but not the work verdict.
const costlierThenCheaper = compare("sample", expensivelyPaired, [
  record({ final: { ...working, full_reviewer_launches: 4 } }),
  record({ final: { ...working, full_reviewer_launches: 1 } }),
], { order: ["candidate-first", "baseline-first"] });
for (const key of ["reduced", "increased", "unknown", "inapplicable", "varied", "contradictory"]) {
  assert.deepEqual(costlierThenCheaper.comparison.work[key], cheaperThenCostlier.comparison.work[key]);
}
assert.equal(costlierThenCheaper.comparison.work.savings.claimed, false);
assert.equal(costlierThenCheaper.comparison.work.savings.reason,
  cheaperThenCostlier.comparison.work.savings.reason);
assert.match(formatPairSummary(costlierThenCheaper), /trial deltas 1, -2/);
assert.deepEqual(costlierThenCheaper.timing.order, ["candidate-first", "baseline-first"]);
assert.match(formatTiming(costlierThenCheaper), /median over 2 paired trials/);
assert.match(formatTiming(costlierThenCheaper), /no speed claim/);
validateComparisonRecord(costlierThenCheaper);

// Equal totals can hide opposite per-trial moves; variation and the increase
// remain visible and the reduction is not claimed.
const cancellingMoves = compare("sample", [
  record({ final: { ...working, full_reviewer_launches: 2 } }),
  record({ final: { ...working, full_reviewer_launches: 2 } }),
], [
  record({ final: { ...working, full_reviewer_launches: 1 } }),
  record({ final: { ...working, full_reviewer_launches: 3 } }),
]);
assert.equal(cancellingMoves.comparison.work.metrics.reviewer_launches.baseline, 4);
assert.equal(cancellingMoves.comparison.work.metrics.reviewer_launches.candidate, 4);
assert.equal(cancellingMoves.comparison.work.metrics.reviewer_launches.delta, 0);
assert.equal(cancellingMoves.comparison.work.savings.claimed, false);
assert.match(formatPairSummary(cancellingMoves),
  /reviewer 4 -> 4 \(trial deltas -1, 1; varied, increased\)/);
validateComparisonRecord(cancellingMoves);

// A later unknown counter blocks the claim even though the first pair fell.
const unknownLater = compare("sample", expensivelyPaired, [
  record({ final: { ...working, full_reviewer_launches: 2 } }),
  record({ final: { ...working, full_reviewer_launches: null } }),
]);
assert.equal(unknownLater.status, "parity");
assert.equal(unknownLater.comparison.work.savings.eligible, true);
assert.equal(unknownLater.comparison.work.savings.claimed, false);
assert.match(unknownLater.comparison.work.savings.reason, /unknown work counts: reviewer_launches/);
assert.equal(unknownLater.comparison.work.metrics.reviewer_launches.delta, null);
assert.deepEqual(unknownLater.comparison.work.unknown, ["reviewer_launches"]);
assert.deepEqual(unknownLater.comparison.work.varied, ["reviewer_launches"]);
assert.match(formatPairSummary(unknownLater), /trial deltas -1, unknown/);
assert.match(formatPairSummary(unknownLater), /unknown: reviewer/);
validateComparisonRecord(unknownLater);

// A later failed trial keeps its evidence and fails the pair closed.
const failedLater = compare("sample", expensivelyPaired, [
  record({ final: { ...working, full_reviewer_launches: 1 } }),
  record({
    final: working,
    passed: false,
    failure: { kind: "fixture", detail: "later trial failed" },
  }),
]);
assert.equal(failedLater.status, "invalid");
assert.equal(failedLater.comparison.work.pairs, 2);
assert.equal(failedLater.comparison.work.trials.length, 2);
assert.equal(failedLater.comparison.work.trials[0].metrics.reviewer_launches.delta, -2);
assert.equal(failedLater.comparison.work.savings.claimed, false);
assert.equal(failedLater.comparison.work.savings.eligible, false);
assert.equal(failedLater.comparison.work.savings.reason, "pair is invalid: harness-failure, trial-variability");
validateComparisonRecord(failedLater);

function replayRecord({ final, beforeReplay = final, beforeResume = final }) {
  return record({
    final,
    observations: [
      { point: "before_receipt_replay", fixture: "sample", ...beforeReplay },
      { point: "before_second_resume", fixture: "sample", ...beforeResume },
      { point: "final", fixture: "sample", ...final },
    ],
  });
}

// Receipt replay variation is visible per trial and blocks a savings claim.
const replayFinal = { ...working, full_reviewer_launches: 2 };
const replayQuiet = replayRecord({ final: replayFinal });
const replayIncreased = replayRecord({
  final: replayFinal,
  beforeReplay: { ...replayFinal, full_reviewer_launches: 1 },
});
const replayVariation = compare("sample", [replayQuiet, replayQuiet], [replayQuiet, replayIncreased]);
assert.equal(replayVariation.status, "parity");
assert.equal(replayVariation.comparison.work.trials[1].metrics.receipt_replay_reviewer_launches.delta, 1);
assert.equal(replayVariation.comparison.work.metrics.receipt_replay_reviewer_launches.delta, 1);
assert.deepEqual(replayVariation.comparison.work.increased, ["receipt_replay_reviewer_launches"]);
assert.deepEqual(replayVariation.comparison.work.varied, ["receipt_replay_reviewer_launches"]);
assert.equal(replayVariation.comparison.work.savings.claimed, false);
assert.match(replayVariation.comparison.work.savings.reason, /work increased: receipt_replay_reviewer_launches/);
assert.match(formatPairSummary(replayVariation), /replay_reviewer 0 -> 1 \(trial deltas 0, 1; varied, increased\)/);
assert.ok("scripted_retry_authorizations" in replayVariation.comparison.work.metrics);
assert.ok("second_resume_coder_launches" in replayVariation.comparison.work.metrics);
validateComparisonRecord(replayVariation);

// A consistently cheaper candidate claims savings across every counter class.
const richerWork = {
  ...working,
  coder_launches: 2,
  full_reviewer_launches: 3,
  scripted_retry_authorizations: 1,
  mock_provider_calls: 1,
};
const leanWork = {
  ...working,
  coder_launches: 2,
  full_reviewer_launches: 2,
  scripted_retry_authorizations: 0,
  mock_provider_calls: 1,
};
const richerReport = replayRecord({
  final: richerWork,
  beforeReplay: { ...richerWork, full_reviewer_launches: 2 },
  beforeResume: { ...richerWork, coder_launches: 1 },
});
const leanReport = replayRecord({
  final: leanWork,
  beforeReplay: { ...leanWork, full_reviewer_launches: 2 },
  beforeResume: { ...leanWork, coder_launches: 2 },
});
const consistentSavings = compare("sample", [richerReport, richerReport], [leanReport, leanReport]);
assert.equal(consistentSavings.status, "parity");
assert.equal(consistentSavings.comparison.work.savings.claimed, true);
for (const name of ["reviewer_launches", "scripted_retry_authorizations",
  "receipt_replay_reviewer_launches", "second_resume_coder_launches"]) {
  assert.ok(consistentSavings.comparison.work.reduced.includes(name), name);
  for (const trial of consistentSavings.comparison.work.trials) {
    assert.ok(trial.metrics[name].delta < 0, `${name} trial ${trial.trial}`);
  }
}
assert.deepEqual(consistentSavings.comparison.work.varied, []);
assert.deepEqual(consistentSavings.comparison.work.contradictory, []);
assert.match(formatPairSummary(consistentSavings),
  /savings claimed: reviewer_launches, scripted_retry_authorizations, receipt_replay_reviewer_launches, second_resume_coder_launches/);
validateComparisonRecord(consistentSavings);

// Report parsing keeps valid records and names malformed or incompatible ones.
const sampleLine = JSON.stringify(parity.sides.baseline.trials[0]);
const parsed = parseCaseRecords(`${sampleLine}\n{not json\n`, "side.jsonl");
assert.equal(parsed.records.length, 1);
assert.match(parsed.errors[0], /is not JSON/);
const incompatible = parseCaseRecords(JSON.stringify({ ...JSON.parse(sampleLine), schema_version: 1 }), "side.jsonl");
assert.equal(incompatible.records.length, 0);
assert.match(incompatible.errors[0], /schema_version/);

const duplicate = groupCaseRecords([parsed.records[0], parsed.records[0]], ["sample"], "baseline");
assert.equal(duplicate.problemsByCase.get("sample").length, 1);
assert.match(duplicate.problemsByCase.get("sample")[0].detail, /2 records/);
const absent = groupCaseRecords([], ["sample"], "candidate");
assert.match(absent.problemsByCase.get("sample")[0].detail, /no record/);
const extra = groupCaseRecords([parsed.records[0]], ["another"], "baseline");
assert.ok(extra.problems.some(problem => problem.code === "unexpected-record"));

// Validation rejects a forged status and a side whose record is not schema v2.
assert.throws(() => validateComparisonRecord({ ...parity, status: "faster" }), /status/);
assert.throws(() => validateComparisonRecord({ ...parity, passed: false }), /passed/);
const forgedSide = structuredClone(parity);
forgedSide.sides.baseline.trials[0].schema_version = 1;
assert.throws(() => validateComparisonRecord(forgedSide), /schema_version/);
const contradictory = structuredClone(savings);
contradictory.status = "invalid";
contradictory.passed = false;
contradictory.comparison.work.savings.eligible = false;
contradictory.problems = [{
  code: "fixture-identity-mismatch", severity: "fatal", side: "comparison",
  detail: "fixture_sha256 differs between sides",
}];
assert.throws(() => validateComparisonRecord(contradictory), /savings\.claimed.*not parity/);
contradictory.comparison.work.savings.eligible = true;
assert.throws(() => validateComparisonRecord(contradictory), /savings\.eligible.*not parity/);

assert.match(formatPairSummary(parity), /PARITY sample/);
assert.match(comparisonSummary([parity, movers, earlierStop, mismatched]), /1 parity, 1 expected change, 1 regression, 1 invalid/);

console.log("PASS paired comparisons keep outcomes, correctness, work and timing distinct");
