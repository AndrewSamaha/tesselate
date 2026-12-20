import assert from "node:assert/strict";
import { buildCaseRecord } from "../../scripts/recovery-report.mjs";
import { aggregateRuns, exitCodeFor } from "../../scripts/compare-recovery.mjs";

const identity = {
  revision: "a".repeat(40),
  fixture_sha256: "b".repeat(64),
  fixture_files_sha256: {
    "omp/tesselate.test.ts": "c".repeat(64),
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
const sideConfig = {
  baseline: { path: "/checkout/baseline", command: ["node", "check-recovery.mjs"] },
  candidate: { path: "/checkout/candidate", command: ["node", "check-recovery.mjs"] },
};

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
const stopped = {
  workflow_state: "stopped",
  recovery_outcome: "stopped",
  coder_launches: 1,
  full_reviewer_launches: 2,
  coding_attempts: 1,
  review_rounds: 1,
  admitted_verdicts: 2,
  correction_calls_reserved: 0,
  mock_provider_calls: 1,
};

function caseRecord(name, {
  final = working,
  expected = final?.recovery_outcome ?? final?.workflow_state ?? "done",
  passed = true,
  failure = null,
} = {}) {
  return buildCaseRecord({
    caseName: name,
    identity,
    passed,
    elapsedMs: 10,
    expectedOutcome: expected,
    observations: final ? [{ point: "final", fixture: name, ...final }] : [],
    requiredObservations: [],
    redactions,
    failure,
  });
}

// A side run defaults to the exit code check-recovery.mjs would produce for
// these records: 0 when every record passed, 1 when a case failed.
function sideRun(records, overrides = {}) {
  return {
    target: "/checkout/target",
    exit_code: records.every(record => record.passed) ? 0 : 1,
    signal: null,
    error: null,
    records,
    parse_errors: [],
    ...overrides,
  };
}

function aggregate(runs, options = {}) {
  const { selectedCases = ["sample"], trials = 1, interrupted = false } = options;
  return aggregateRuns({
    selectedCases,
    runs,
    trials,
    order: ["baseline-first"],
    elapsedMs: 5,
    sides: sideConfig,
    compareCommand: ["node", "compare-recovery.mjs"],
    interrupted,
  });
}

function problem(record, code) {
  return record.problems.find(item => item.code === code);
}

function failingSampleWithName(name) {
  return caseRecord(name, {
    final: stopped,
    expected: "done",
    passed: false,
    failure: { kind: "outcome", detail: "fixture did not reach expected outcome: done (observed stopped)" },
  });
}

// A clean pair produces exactly one record per selected case and one record per
// side per trial, with actionable reruns.
const cleanRuns = {
  baseline: [sideRun([caseRecord("sample")])],
  candidate: [sideRun([caseRecord("sample")])],
};
const clean = aggregate(cleanRuns);
assert.equal(clean.length, 1);
assert.equal(clean[0].status, "parity");
assert.equal(clean[0].passed, true);
assert.equal(clean[0].sides.baseline.trials.length, 1);
assert.equal(clean[0].sides.candidate.trials.length, 1);
assert.deepEqual(clean[0].rerun.baseline.slice(2), ["sample", "--target", "/checkout/baseline", "--json"]);
assert.equal(exitCodeFor(cleanRuns, clean), 0);

// An extra row on either side is fatal for the selected pair, names the side,
// trial and case, and keeps the valid evidence instead of building a
// comparison for the unselected case.
for (const side of ["baseline", "candidate"]) {
  const runs = {
    baseline: [sideRun([caseRecord("sample")])],
    candidate: [sideRun([caseRecord("sample")])],
  };
  runs[side] = [sideRun([caseRecord("sample"), caseRecord("extra")])];
  const records = aggregate(runs);
  assert.equal(records.length, 1);
  assert.equal(records[0].status, "invalid");
  const unexpected = problem(records[0], "unexpected-record");
  assert.ok(unexpected, `${side} extra row must be fatal`);
  assert.equal(unexpected.side, side);
  assert.match(unexpected.detail, new RegExp(`trial 1.*${side}.*"extra"`));
  assert.equal(records[0].sides[side].trials.length, 1);
  assert.equal(records[0].sides[side].runs[0].unexpected_records.length, 1);
  assert.equal(records[0].sides[side].runs[0].unexpected_records[0].case, "extra");
  assert.equal(exitCodeFor(runs, records), 1);
}

// An extra row that appears only in a later trial names that trial.
const laterRuns = {
  baseline: [sideRun([caseRecord("sample")]), sideRun([caseRecord("sample"), caseRecord("extra")])],
  candidate: [sideRun([caseRecord("sample")]), sideRun([caseRecord("sample")])],
};
const later = aggregate(laterRuns, { trials: 2 });
const laterProblem = problem(later[0], "unexpected-record");
assert.ok(laterProblem);
assert.match(laterProblem.detail, /trial 2/);
assert.equal(later[0].sides.baseline.trials.length, 2);
assert.equal(later[0].status, "invalid");
assert.equal(exitCodeFor(laterRuns, later), 1);

// Missing and duplicate rows stay fatal at the case level.
const missingRuns = {
  baseline: [sideRun([], { exit_code: 1 })],
  candidate: [sideRun([caseRecord("sample")])],
};
const missing = aggregate(missingRuns);
assert.equal(missing[0].status, "invalid");
assert.ok(problem(missing[0], "missing-record"));
assert.ok(problem(missing[0], "side-command-failed"));
assert.equal(missing[0].sides.baseline.trials.length, 0);
assert.equal(exitCodeFor(missingRuns, missing), 1);

const duplicateRuns = {
  baseline: [sideRun([caseRecord("sample"), caseRecord("sample")])],
  candidate: [sideRun([caseRecord("sample")])],
};
const duplicate = aggregate(duplicateRuns);
assert.equal(duplicate.length, 1);
assert.equal(duplicate[0].status, "invalid");
assert.ok(problem(duplicate[0], "duplicate-record"));
assert.equal(duplicate[0].sides.baseline.trials.length, 2);
assert.equal(exitCodeFor(duplicateRuns, duplicate), 1);

// A nonzero exit is fatal when every received row passed, even though the rows
// themselves look green.
const greenExitRuns = {
  baseline: [sideRun([caseRecord("sample")], { exit_code: 1 })],
  candidate: [sideRun([caseRecord("sample")])],
};
const greenExit = aggregate(greenExitRuns);
assert.equal(greenExit[0].status, "invalid");
assert.ok(greenExit[0].sides.baseline.trials[0].passed);
assert.match(problem(greenExit[0], "side-command-failed").detail,
  /trial 1: baseline exited 1 without a failing selected case record/);
assert.equal(exitCodeFor(greenExitRuns, greenExit), 1);

// An unselected failing record cannot explain exit 1 for the selected pair.
const unselectedFailureRuns = {
  baseline: [sideRun([caseRecord("sample"), failingSampleWithName("extra")])],
  candidate: [sideRun([caseRecord("sample")])],
};
const unselectedFailure = aggregate(unselectedFailureRuns);
assert.ok(problem(unselectedFailure[0], "unexpected-record"));
assert.match(problem(unselectedFailure[0], "side-command-failed").detail,
  /baseline exited 1 without a failing selected case record/);
assert.equal(exitCodeFor(unselectedFailureRuns, unselectedFailure), 1);

// Exit codes other than 0, 1 and 2 are unexplained even with a failing row.
const failingSample = caseRecord("sample", {
  final: stopped,
  expected: "done",
  passed: false,
  failure: { kind: "outcome", detail: "fixture did not reach expected outcome: done (observed stopped)" },
});
const exitThreeRuns = {
  baseline: [sideRun([failingSample], { exit_code: 3 })],
  candidate: [sideRun([failingSample])],
};
const exitThree = aggregate(exitThreeRuns);
assert.equal(exitThree[0].status, "invalid");
assert.match(problem(exitThree[0], "side-command-failed").detail, /baseline exited 3 unexpectedly/);
assert.equal(exitCodeFor(exitThreeRuns, exitThree), 1);

// A passing expected stop is not a harness failure.
const stopRuns = {
  baseline: [sideRun([caseRecord("mover", { final: stopped, expected: "stopped" })])],
  candidate: [sideRun([caseRecord("mover", { final: stopped, expected: "stopped" })])],
};
const stop = aggregate(stopRuns, { selectedCases: ["mover"] });
assert.equal(stop[0].status, "parity");
assert.equal(stop[0].passed, true);
assert.equal(problem(stop[0], "side-command-failed"), undefined);
assert.equal(exitCodeFor(stopRuns, stop), 0);

// Exit 1 is explained by its failing case: that case keeps its diagnosis and
// the unrelated passing case is not relabelled as a harness failure.
const explainedRuns = {
  baseline: [sideRun([caseRecord("green"), caseRecord("broken")])],
  candidate: [sideRun([caseRecord("green"), failingSampleWithName("broken")])],
};
const explained = aggregate(explainedRuns, { selectedCases: ["green", "broken"] });
assert.equal(explained.length, 2);
const explainedByName = new Map(explained.map(record => [record.case, record]));
assert.equal(explainedByName.get("green").status, "parity");
assert.equal(problem(explainedByName.get("green"), "side-command-failed"), undefined);
assert.equal(explainedByName.get("broken").status, "regression");
assert.ok(problem(explainedByName.get("broken"), "unexpected-result"));
assert.equal(problem(explainedByName.get("broken"), "side-command-failed"), undefined);
assert.equal(exitCodeFor(explainedRuns, explained), 1);

// A prerequisite exit keeps exit code 2.
const prerequisiteRuns = {
  baseline: [sideRun([], { exit_code: 2 })],
  candidate: [sideRun([caseRecord("sample")])],
};
const prerequisite = aggregate(prerequisiteRuns);
assert.equal(prerequisite[0].status, "invalid");
assert.ok(problem(prerequisite[0], "side-prerequisite"));
assert.equal(exitCodeFor(prerequisiteRuns, prerequisite), 2);

// A short trial set and an interruption are failures even when the rows that
// did arrive are green.
const shortRuns = {
  baseline: [sideRun([caseRecord("sample")])],
  candidate: [sideRun([caseRecord("sample")])],
};
const short = aggregate(shortRuns, { trials: 2 });
assert.equal(short[0].status, "invalid");
assert.match(problem(short[0], "trial-set-incomplete").detail, /completed 1 of 2 requested trial/);
assert.equal(exitCodeFor(shortRuns, short), 1);

const interruptedRuns = {
  baseline: [sideRun([caseRecord("sample")])],
  candidate: [],
};
const interrupted = aggregate(interruptedRuns, { interrupted: true });
assert.equal(interrupted[0].status, "invalid");
assert.ok(problem(interrupted[0], "run-interrupted"));
assert.equal(exitCodeFor(interruptedRuns, interrupted, { interrupted: true }), 1);

const signalledRuns = {
  baseline: [sideRun([], { exit_code: null, signal: "SIGTERM" })],
  candidate: [sideRun([caseRecord("sample")])],
};
const signalled = aggregate(signalledRuns);
assert.equal(signalled[0].status, "invalid");
assert.match(problem(signalled[0], "side-command-failed").detail, /baseline ended on SIGTERM/);
assert.equal(exitCodeFor(signalledRuns, signalled), 1);

// Cheaper candidate work cannot claim savings when an extra row invalidates the
// run.
const expensive = caseRecord("sample", { final: { ...working, full_reviewer_launches: 3 } });
const cheap = caseRecord("sample", { final: { ...working, full_reviewer_launches: 1 } });
const savingRuns = {
  baseline: [sideRun([expensive])],
  candidate: [sideRun([cheap, caseRecord("extra")])],
};
const saving = aggregate(savingRuns);
assert.equal(saving[0].status, "invalid");
assert.equal(saving[0].comparison.work.savings.eligible, false);
assert.equal(saving[0].comparison.work.savings.claimed, false);
assert.equal(exitCodeFor(savingRuns, saving), 1);

console.log("PASS paired aggregation rejects unexpected rows and unexplained exits");
