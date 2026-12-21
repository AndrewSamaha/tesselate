import assert from "node:assert/strict";
import { requiredObservations, unmetObservations } from "../../scripts/recovery-cases.mjs";
import {
  REPORT_SCHEMA_VERSION,
  buildCaseRecord,
  parseReportLines,
  receiptReplayDelta,
  reportSummary,
  sanitizeFailure,
  validateCaseRecord,
} from "../../scripts/recovery-report.mjs";
import { buildComparisonRecord, parseCaseRecords } from "../../scripts/recovery-compare.mjs";

const identity = {
  revision: "a".repeat(40),
  fixture_sha256: "b".repeat(64),
  fixture_files_sha256: {
    "omp/tesselate.test.ts": "c".repeat(64),
    "omp/tests/fixtures/worker.cjs": "d".repeat(64),
    "omp/oracles/evaluate-readiness.cjs": "e".repeat(64),
  },
  binary_sha256: "f".repeat(64),
  workflow_modules_sha256: "1".repeat(64),
  node_version: "v24.22.1",
  runtime: { node: "v24.22.1", platform: "linux", arch: "x64" },
};
const redactions = {
  sandbox: "/tmp/tesselate-check-fixture",
  checkout: "/checkout/tesselate",
  target: "/checkout/tesselate",
  tmpRoot: "/tmp",
};
const build = (caseName: string, group: string | null, final: Record<string, unknown> | null, options = {}) =>
  buildCaseRecord({
    caseName,
    group,
    identity,
    passed: final !== null,
    elapsedMs: 1234,
    expectedOutcome: final ? final.recovery_outcome ?? final.workflow_state ?? null : "done",
    observations: final ? [final] : [],
    redactions,
    ...options,
  });

const ready = {
  point: "final",
  fixture: "oracle-correct",
  workflow_state: "done",
  delivered_sha: "2".repeat(40),
  validation_sha: "2".repeat(40),
  reviewed_sha: "2".repeat(40),
  validation_passed: true,
  validation_outcome: "passed",
  review_rounds: 1,
  full_reviewer_launches: 2,
  coder_launches: 1,
  coding_attempts: 1,
  admitted_verdicts: 2,
  correction_calls_reserved: 0,
  conflicting_reviewer_verdicts: null,
  independent_reviewers: 2,
  final_passes: 2,
  oracle: "correct",
  oracle_evaluation: "pass",
  oracle_readiness: true,
  oracle_status: 0,
  oracle_signal: null,
  oracle_error: null,
  oracle_workflow: "finished",
  ready_checkpoint: true,
  mock_provider_calls: null,
};
const readyRecord = build("oracle-correct", "successful-feature", ready);
assert.equal(readyRecord.schema_version, REPORT_SCHEMA_VERSION);
assert.equal(readyRecord.passed, true);
assert.equal(readyRecord.observation_status, "final");
assert.equal(readyRecord.observed_outcome, "done");
assert.equal(readyRecord.counters.reviewer_launches, 2);
assert.equal(readyRecord.counters.correction_reservations, 0);
assert.deepEqual(readyRecord.shas, {
  delivered: ready.delivered_sha,
  validation: ready.validation_sha,
  reviewed: ready.reviewed_sha,
  before: null,
  after: null,
  evaluated: ready.validation_sha,
});
assert.equal(readyRecord.evidence.workflow.workflow_state, "done");
assert.equal(readyRecord.evidence.validation.validation_passed, true);
assert.equal(readyRecord.evidence.readiness.ready_checkpoint, true);
assert.equal(readyRecord.evidence.correctness.oracle_evaluation, "pass");
assert.equal(readyRecord.evidence.review.independent_reviewers, 2);
assert.equal(readyRecord.evidence.compile.resolutions, null);
assert.equal("cost" in readyRecord, false);
assert.equal("model_cost" in readyRecord, false);
assert.deepEqual(JSON.parse(JSON.stringify(readyRecord)), readyRecord);
validateCaseRecord(readyRecord);

const refusal = build("verdict-unrepairable", null, {
  point: "final",
  workflow_state: "stopped",
  review_rounds: 1,
  admitted_verdicts: 2,
  conflicting_reviewer_verdicts: 0,
  correction_calls_reserved: 0,
  mock_provider_calls: null,
});
assert.equal(refusal.passed, true);
assert.equal(refusal.observed_outcome, "stopped");
assert.equal(refusal.counters.correction_reservations, 0);
assert.equal(refusal.counters.mock_provider_calls, null);
validateCaseRecord(refusal);

const exhausted = build("response-bound", "exhausted-budget", {
  point: "final",
  workflow_state: "stopped",
  affected_attempt_id: "9".repeat(16),
  blocked: "correction_calls_exhausted",
  calls_used: 2,
  calls_limit: 2,
  remaining_calls: 0,
  retry_candidates: 0,
  remedy: null,
  provider_calls_after_restarts: 2,
  correction_calls_reserved: 2,
  mock_provider_calls: 2,
  review_rounds: 3,
  admitted_verdicts: 1,
  peer_verdicts_preserved: true,
  current_round_verdicts: 1,
});
assert.equal(exhausted.evidence.recovery.blocked, "correction_calls_exhausted");
assert.equal(exhausted.evidence.recovery.remaining_calls, 0);
assert.equal(exhausted.counters.correction_reservations, 2);
assert.equal(exhausted.counters.mock_provider_calls, 2);
validateCaseRecord(exhausted);

const falseReady = build("oracle-missed-defect", "invalid-implementation", {
  point: "final",
  workflow_state: "done",
  validation_passed: true,
  validation_outcome: "passed",
  ready_checkpoint: true,
  oracle: "incorrect",
  oracle_evaluation: "fail",
  oracle_readiness: true,
  oracle_status: 1,
  oracle_signal: null,
  oracle_error: null,
  delivered_sha: "3".repeat(40),
  validation_sha: "3".repeat(40),
  reviewed_sha: "3".repeat(40),
  review_rounds: 1,
  full_reviewer_launches: 2,
  coder_launches: 1,
  coding_attempts: 1,
  admitted_verdicts: 2,
  correction_calls_reserved: 0,
  mock_provider_calls: null,
});
assert.equal(falseReady.passed, true);
assert.equal(falseReady.evidence.workflow.workflow_state, "done");
assert.equal(falseReady.evidence.validation.validation_passed, true);
assert.equal(falseReady.evidence.readiness.ready_checkpoint, true);
assert.equal(falseReady.evidence.correctness.oracle_evaluation, "fail");
assert.equal(falseReady.evidence.correctness.oracle_status, 1);
validateCaseRecord(falseReady);

const crashBefore = {
  point: "before_second_resume",
  coder_launches: 2,
  full_reviewer_launches: 4,
  coding_attempts: 2,
  review_rounds: 2,
  admitted_verdicts: 4,
  correction_calls_reserved: 1,
  mock_provider_calls: null,
};
const crashAfter = {
  point: "final",
  workflow_state: "done",
  fault_fired: true,
  fault_scenario: "crash-review",
  fault_point: "after-review-submission",
  second_resume_inert: true,
  duplicate_reviewer_votes: false,
  succeeded_reviewer_attempts: 4,
  verdicts_preserved: true,
  rounds_preserved: true,
  correction_actions: 1,
  coder_launches: 2,
  full_reviewer_launches: 4,
  coding_attempts: 2,
  review_rounds: 2,
  admitted_verdicts: 4,
  correction_calls_reserved: 1,
  mock_provider_calls: null,
};
const crash = buildCaseRecord({
  caseName: "crash-review",
  group: "crash-recovery",
  identity,
  passed: true,
  elapsedMs: 4321,
  expectedOutcome: "done",
  observations: [crashBefore, crashAfter],
  redactions,
});
assert.deepEqual(crash.second_resume_delta, {
  coder_launches: 0,
  reviewer_launches: 0,
  task_attempts: 0,
  review_rounds: 0,
  admitted_verdicts: 0,
  correction_reservations: 0,
  mock_provider_calls: null,
});
assert.equal(crash.counters.mock_provider_calls, null);
assert.equal(crash.evidence.recovery.fault_fired, true);
assert.equal(crash.evidence.recovery.second_resume_inert, true);
validateCaseRecord(crash);

const replayBefore = {
  point: "before_receipt_replay",
  coder_launches: 1,
  coding_attempts: 1,
  full_reviewer_launches: 2,
  review_rounds: 1,
  admitted_verdicts: 1,
  correction_calls_reserved: 0,
  mock_provider_calls: 1,
};
const replayScoped = {
  point: "before_scoped_review",
  full_reviewer_launches: 0,
};
const replayAfter = {
  point: "final",
  workflow_state: "finished",
  coder_launches: 1,
  coding_attempts: 1,
  full_reviewer_launches: 2,
  review_rounds: 1,
  admitted_verdicts: 2,
  correction_calls_reserved: 0,
  mock_provider_calls: 1,
};
const replay = buildCaseRecord({
  caseName: "response-auto",
  group: "malformed-review",
  identity,
  passed: true,
  elapsedMs: 900,
  expectedOutcome: "finished",
  observations: [replayScoped, replayBefore, replayAfter],
  redactions,
});
assert.deepEqual(receiptReplayDelta([replayBefore, replayAfter], replayAfter), {
  coder_launches: 0,
  coding_attempts: 0,
  full_reviewer_launches: 0,
  review_rounds: 0,
  admitted_verdicts: 1,
  correction_calls_reserved: 0,
  mock_provider_calls: 0,
});
assert.deepEqual(replay.receipt_replay_delta, receiptReplayDelta([replayBefore, replayAfter], replayAfter));
assert.equal(replay.second_resume_delta, null);
validateCaseRecord(replay);

const harness = build("oracle-correct", "successful-feature", null, {
  passed: false,
  expectedOutcome: "done",
  observations: [{ point: "before_scoped_review", workflow_state: "coding" }],
  failure: {
    kind: "harness",
    detail: `fixture finished without a final observation in ${redactions.sandbox}`,
  },
});
assert.equal(harness.passed, false);
assert.equal(harness.observation_status, "partial");
assert.equal(harness.observed_outcome, null);
assert.equal(harness.failure.kind, "harness");
assert.equal(harness.failure.detail, "fixture finished without a final observation in <sandbox>");
assert.equal(harness.error, harness.failure.detail);
assert.ok(Object.values(harness.counters).every(value => value === null));
validateCaseRecord(harness);

const empty = build("oracle-correct", "successful-feature", null, {
  passed: false,
  observations: [],
  failure: { kind: "timeout", detail: "timed out after 90s" },
});
assert.equal(empty.observation_status, "none");
assert.ok(Object.values(empty.counters).every(value => value === null));
validateCaseRecord(empty);

const sanitized = sanitizeFailure(
  `fixture failed in ${redactions.sandbox}/state and ${redactions.checkout}/omp with Bearer abc.def ghp_1234567890 and OPENAI_API_KEY=secret`,
  redactions,
);
assert.equal(sanitized, "fixture failed in <sandbox>/state and <checkout>/omp with Bearer <redacted> <redacted-token> and OPENAI_API_KEY=<redacted>");
assert.doesNotMatch(sanitized, /abc\.def|ghp_|secret/);
assert.equal(sanitizeFailure("line\nline\tline"), "line line line");
assert.equal(sanitizeFailure("x".repeat(600)).length, 500);

const lines = `${JSON.stringify(readyRecord)}\n\n${JSON.stringify(harness)}\n`;
const parsed = parseReportLines(lines, "sample.jsonl");
assert.equal(parsed.length, 2);
assert.equal(reportSummary(parsed, 5_000), "1 passed, 1 failed, 2 attempted, 1 group in 5000 ms");
assert.throws(() => parseReportLines('{"case":"incomplete"}\n', "bad.jsonl"), /bad\.jsonl line 1 \(case incomplete\): record lacks schema_version/);
assert.throws(() => parseReportLines("", "empty.jsonl"), /contains no JSON Lines records/);

assert.throws(() => validateCaseRecord({ ...readyRecord, schema_version: 1 }), /schema_version/);
const undefinedCounter = structuredClone(readyRecord);
undefinedCounter.counters.coder_launches = undefined;
assert.throws(() => validateCaseRecord(undefinedCounter), /counters\.coder_launches is undefined/);
const missingObservation = structuredClone(readyRecord);
delete missingObservation.observations;
assert.throws(() => validateCaseRecord(missingObservation), /lacks observations/);
assert.throws(() => validateCaseRecord({ ...readyRecord, passed: false }), /false without a failure/);
assert.throws(() => validateCaseRecord({
  ...readyRecord,
  passed: false,
  error: "x",
  failure: { kind: "guess", detail: "x" },
}), /failure\.kind/);
assert.throws(() => validateCaseRecord({ ...harness, error: "raw sandbox /tmp/secret" }), /does not match/);

// Movers keeps both historical expectations: a declared stop and a declared
// admission are valid outcomes for the same ungrouped case.
const moversStopped = build("verdict-legacy-cap", null, {
  point: "final",
  workflow_state: "stopped",
  recovery_outcome: "stopped",
  admitted_verdicts: 2,
  conflicting_reviewer_verdicts: 0,
  correction_calls_reserved: 0,
});
assert.equal(moversStopped.passed, true);
assert.equal(moversStopped.observed_outcome, "stopped");
validateCaseRecord(moversStopped);
const moversAdmitted = build("verdict-legacy-cap", null, {
  point: "final",
  workflow_state: "stopped",
  recovery_outcome: "admitted",
  admitted_verdicts: 3,
  conflicting_reviewer_verdicts: 0,
  correction_calls_reserved: 0,
});
assert.equal(moversAdmitted.passed, true);
assert.equal(moversAdmitted.observed_outcome, "admitted");
validateCaseRecord(moversAdmitted);

// A failed record with final evidence can still be well-formed when it names
// the registered observation that was unmet.
const unmet = build("oracle-correct", "successful-feature", { ...ready, independent_reviewers: 1, final_passes: 1 }, {
  passed: false,
  failure: { kind: "observation", detail: "required observation not met: two independent reviewers pass" },
});
assert.equal(unmet.observation_status, "final");
assert.equal(unmet.observed_outcome, "done");
validateCaseRecord(unmet);

// Derived fields are re-read from the observations, so a saved report cannot
// contradict its own evidence or invent measurements.
assert.equal(readyRecord.required_observations.length, requiredObservations("oracle-correct").length);
assert.deepEqual(readyRecord.required_observations, requiredObservations("oracle-correct"));
assert.deepEqual(parseReportLines(
  [readyRecord, refusal, exhausted, falseReady, crash, replay, moversStopped, moversAdmitted, unmet]
    .map(record => JSON.stringify(record)).join("\n"),
  "round-trip.jsonl",
).length, 9);
assert.throws(() => validateCaseRecord({ ...unmet, failure: { kind: "outcome", detail: unmet.failure.detail } }),
  /record\.failure\.kind is outcome without an observed outcome that differs from the expectation/);

assert.throws(() => validateCaseRecord({ ...harness, passed: true, error: null, failure: null }),
  /record\.passed is true without a final observation/);
assert.throws(() => validateCaseRecord({ ...readyRecord, expected_outcome: "stopped" }),
  /record\.observed_outcome does not match the declared expectation/);

const alteredReadiness = structuredClone(readyRecord);
alteredReadiness.evidence.readiness.ready_checkpoint = false;
assert.throws(() => validateCaseRecord(alteredReadiness),
  /record\.evidence\.readiness\.ready_checkpoint does not match the final observation/);

const alteredOracle = structuredClone(falseReady);
alteredOracle.evidence.correctness.oracle_evaluation = "pass";
assert.throws(() => validateCaseRecord(alteredOracle),
  /record\.evidence\.correctness\.oracle_evaluation does not match the final observation/);

const alteredSha = structuredClone(readyRecord);
alteredSha.shas.delivered = "4".repeat(40);
assert.throws(() => validateCaseRecord(alteredSha),
  /record\.shas\.delivered does not match the final observation/);

const zeroReceiptDelta = {
  coder_launches: 0,
  coding_attempts: 0,
  full_reviewer_launches: 0,
  review_rounds: 0,
  admitted_verdicts: 0,
  correction_calls_reserved: 0,
  mock_provider_calls: 0,
};
const forgedReplay = structuredClone(readyRecord);
forgedReplay.receipt_replay_delta = zeroReceiptDelta;
assert.throws(() => validateCaseRecord(forgedReplay),
  /record\.receipt_replay_delta is not null without the source observations/);

const forgedSecondResume = structuredClone(readyRecord);
forgedSecondResume.second_resume_delta = {
  coder_launches: 0,
  reviewer_launches: 0,
  task_attempts: 0,
  review_rounds: 0,
  admitted_verdicts: 0,
  correction_reservations: 0,
  mock_provider_calls: 0,
};
assert.throws(() => validateCaseRecord(forgedSecondResume),
  /record\.second_resume_delta is not null without the source observations/);

const forgedDelta = structuredClone(crash);
forgedDelta.second_resume_delta.coder_launches = 1;
assert.throws(() => validateCaseRecord(forgedDelta),
  /record\.second_resume_delta\.coder_launches does not match the source observations/);

const tamperedEvidenceList = structuredClone(readyRecord);
tamperedEvidenceList.required_observations = [];
assert.throws(() => validateCaseRecord(tamperedEvidenceList),
  /record\.required_observations does not match the registered case evidence/);

const underReviewed = structuredClone(readyRecord);
const underReviewedFinal = underReviewed.observations[0] as Record<string, unknown>;
underReviewedFinal.independent_reviewers = 1;
underReviewedFinal.final_passes = 1;
underReviewed.evidence.review.independent_reviewers = 1;
underReviewed.evidence.review.final_passes = 1;
assert.throws(() => validateCaseRecord(underReviewed),
  /record\.required_observations not met by the final observation: two independent reviewers pass/);

// The same contradiction is rejected by saved-report validation and by paired ingestion.
assert.throws(() => parseReportLines(`${JSON.stringify(alteredSha)}\n`, "tampered.jsonl"),
  /tampered\.jsonl line 1 \(case oracle-correct\): record\.shas\.delivered does not match the final observation/);
const pairedParse = parseCaseRecords(`${JSON.stringify(alteredReadiness)}\n`, "candidate.jsonl");
assert.equal(pairedParse.records.length, 0);
assert.match(pairedParse.errors[0],
  /candidate\.jsonl line 1 \(case oracle-correct\): record\.evidence\.readiness\.ready_checkpoint does not match the final observation/);
assert.throws(() => buildComparisonRecord({
  caseName: "oracle-correct",
  baselineTrials: [readyRecord],
  candidateTrials: [alteredSha],
  compareElapsedMs: 10,
}), /sides\.candidate\.trials\[0\] record\.shas\.delivered does not match the final observation/);

// The Movers incident case accepts the measured overflow baseline and the
// admitted fix, but neither one may pass with the other's boundary evidence or
// without the successful control checkpoint.
const moversFinal = {
  point: "final",
  workflow_state: "coding",
  recovery_outcome: "overflow",
  failing_boundary: "native_open",
  native_bytes: 48750,
  packet_limit_bytes: 32768,
  review_rounds: 2,
  admitted_verdicts: 3,
  rejected_verdicts: 3,
  distinct_reviewers: 3,
  final_findings: 16,
  overlapping_findings: 4,
  delivered_sha: "a".repeat(40),
  prior_resolutions: 18,
  advisory_bytes: 16487,
  control_admitted: true,
  spec_bytes: 801,
  packet_sections: { specification: 801, reviews: 36515, resolutions: 7615 },
  admitted_checkpoint: false,
};
const moversContext = { observations: [moversFinal], replay: null };
assert.deepEqual(unmetObservations("movers-checkpoint-overflow", moversFinal, moversContext), []);
const wrongBoundary = { ...moversFinal, failing_boundary: "supervisor_envelope" };
assert.match(unmetObservations("movers-checkpoint-overflow", wrongBoundary, { observations: [wrongBoundary], replay: null }).join("; "),
  /overflow names the native open boundary/);
const missingControl = { ...moversFinal, control_admitted: false };
assert.match(unmetObservations("movers-checkpoint-overflow", missingControl, { observations: [missingControl], replay: null }).join("; "),
  /smaller control checkpoint/);
const missingSections = { ...moversFinal, packet_sections: {} };
assert.match(unmetObservations("movers-checkpoint-overflow", missingSections, { observations: [missingSections], replay: null }).join("; "),
  /spec and packet sections/);
const admitted = { ...moversFinal, recovery_outcome: "admitted", failing_boundary: "none", admitted_checkpoint: true,
  durable_brief_candidate: moversFinal.delivered_sha, durable_brief_revision: 1, durable_brief_round: 3,
  durable_brief_digest: "b".repeat(64), resume_checkpoints_delta: 1,
  resume_correction_actions_delta: 0, resume_coder_launches_delta: 0, resume_reviewer_launches_delta: 0,
  resume_rounds_delta: 0, resume_verdicts_delta: 0, resume_allowance_delta: 0,
  replay_correction_actions_delta: 0, replay_checkpoints_delta: 0, replay_allowance_delta: 0,
  replay_coder_launches_delta: 0 };
assert.deepEqual(unmetObservations("movers-checkpoint-overflow", admitted, { observations: [admitted], replay: null }), []);
const admittedWithoutCheckpoint = { ...admitted, admitted_checkpoint: false };
assert.match(unmetObservations("movers-checkpoint-overflow", admittedWithoutCheckpoint,
  { observations: [admittedWithoutCheckpoint], replay: null }).join("; "), /admission leaves the boundary clear/);
const admittedWithNewCoder = { ...admitted, resume_coder_launches_delta: 1 };
assert.match(unmetObservations("movers-checkpoint-overflow", admittedWithNewCoder,
  { observations: [admittedWithNewCoder], replay: null }).join("; "), /resume reuses the saved rejections/);
const admittedWithStaleBrief = { ...admitted, durable_brief_candidate: "b".repeat(40) };
assert.match(unmetObservations("movers-checkpoint-overflow", admittedWithStaleBrief,
  { observations: [admittedWithStaleBrief], replay: null }).join("; "), /durable brief stays on the same run/);
const admittedWithReplayAction = { ...admitted, replay_correction_actions_delta: 1 };
assert.match(unmetObservations("movers-checkpoint-overflow", admittedWithReplayAction,
  { observations: [admittedWithReplayAction], replay: null }).join("; "), /replay creates no duplicate correction action/);

console.log("PASS recovery reports keep outcome categories, counters and replay deltas distinct");
