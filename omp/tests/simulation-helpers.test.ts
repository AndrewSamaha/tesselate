import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import faults from "./fixtures/faults.cjs";
import evidence from "./fixtures/evidence.cjs";

const root = mkdtempSync(join(tmpdir(), "tesselate-simulation-helper-"));
try {
  // Negative control: a missing trigger cannot be mistaken for a fired fault.
  assert.throws(() => faults.verifyFaultTrigger(root, "crash-review"), /did not fire at after-review-submission/);
  assert.throws(() => faults.verifyFaultTrigger(root, "shared-regression-crash"), /did not fire at before-regression-evidence/);
  faults.recordFaultTrigger(root, "crash-disposition", faults.faultPoint("crash-disposition"));
  const trigger = faults.verifyFaultTrigger(root, "crash-disposition");
  assert.equal(trigger.scenario, "crash-disposition");
  assert.equal(trigger.point, "after-finding-disposition");
  // The same injection point still distinguishes which scenario fired.
  assert.throws(() => faults.verifyFaultTrigger(root, "crash-correction-dispatch"), /names scenario crash-disposition/);
  assert.throws(() => faults.recordFaultTrigger(root, "crash-review", "after-finding-disposition"), /expected after-review-submission/);
  writeFileSync(join(root, "worker-launches.jsonl"), "{not json\n");
  assert.throws(() => evidence.readLaunches(root), /Malformed worker-launches.jsonl line 1/);
} finally {
  rmSync(root, { recursive: true, force: true });
}

const occurrenceRoot = mkdtempSync(join(tmpdir(), "tesselate-simulation-occurrence-"));
try {
  const point = faults.faultPoint("cross-round");
  assert.equal(point, "after-finding-disposition");
  assert.equal(faults.faultOccurrence("cross-round"), 2);
  // A fault at the right hook but the wrong repetition is not the scenario.
  assert.throws(() => faults.recordFaultTrigger(occurrenceRoot, "cross-round", point, 1), /occurrence 1, expected 2/);
  assert.throws(() => faults.verifyFaultTrigger(occurrenceRoot, "cross-round"), /did not fire .* no trigger/);
  faults.recordFaultTrigger(occurrenceRoot, "cross-round", point, 2);
  assert.equal(faults.verifyFaultTrigger(occurrenceRoot, "cross-round").occurrence, 2);
  // Two scenarios share the hook and the occurrence, but not their identity.
  assert.throws(() => faults.verifyFaultTrigger(occurrenceRoot, "two-corrections"), /names scenario cross-round/);
  assert.throws(() => faults.recordFaultTrigger(occurrenceRoot, "cross-round", point, 2), /EEXIST|file already exists/);
} finally {
  rmSync(occurrenceRoot, { recursive: true, force: true });
}

const task = { id: "task", owner: "coder" };
const rounds = [{ id: "round-1" }, { id: "round-2" }];
const verdict = (id: string, round: string, reviewer: string) => ({ id, round_id: round, reviewer, passed: true, findings: [] });
const verdicts = [
  verdict("v1", "round-1", "reviewer-1"), verdict("v2", "round-1", "reviewer-2"),
  verdict("v3", "round-2", "reviewer-1"), verdict("v4", "round-2", "reviewer-2"),
];
const reviewerKeys = ["reviewer-0-round-1", "reviewer-1-round-1", "reviewer-0-round-2", "reviewer-1-round-2"];
const launches = [
  { role: "coder", session: "/runs/session-workflow-build-coder-0" },
  ...reviewerKeys.map(key => ({ role: "reviewer", session: `/runs/session-workflow-build-${key}` })),
];
const attempts = [
  { id: "a0", role: "coder", outcome: "succeeded", label: "workflow-build-coder-0" },
  ...reviewerKeys.map((key, index) => ({ id: `a${index + 1}`, role: "reviewer", outcome: "succeeded", label: `workflow-build-${key}` })),
];
const correction = {
  attempt_id: "a1", task_id: "task", round_id: "round-1", reviewer: "reviewer-1", spec_revision: 1,
  scope_hash: "scope", response_hash: "response",
  budget: { calls: 2, input_tokens: 100, output_tokens: 20, seconds: 60 }, blocked: null, retry: null,
  turns: [{
    ordinal: 1, reserved_at: "2026-12-20T00:00:00Z", request_hash: "request", receipt_hash: "receipt",
    result: { code: "clarify_verdict", passed: true },
    usage: { input_tokens: 10, cached_tokens: 0, output_tokens: 2, cost_usd: 0.1 },
    received_at: "2026-12-20T00:00:01Z",
  }],
};
const actions = [{
  id: "action-1", applied_event: "event-1", checkpoint_id: "checkpoint-1", spec_revision: 1,
  task_id: "task", task_revision: 2, candidate: null,
  decision: { decision: { action: "correct" }, finding_groups: [] },
}];
const deliveries = [{
  attempt_id: "a0", task_id: "task", actor: "coder", spec_revision: 1, candidate: null, role: "coder",
  instruction_ids: [], manifest_hash: "manifest", acknowledged: true, blocked: false, action_id: "",
  startup_acknowledged: true, prompt: { hash: "prompt", launch_log_hash: "launch" },
}];
const instructions = [{ id: "instruction-1", task_id: "task", attempt_id: "a0", spec_revision: 1, kind: "GUIDANCE", hash: "instruction", acknowledged: true }];
const grants = [{
  id: "grant-1", human_source: "human", reason: "retry", scope: { review_seconds: 60 }, one_shot: true,
  expires_at: "2026-12-21T00:00:00Z", consumed_at: "2026-12-20T00:00:00Z", revoked_at: null,
}];
const base = {
  task, rounds, verdicts, launches,
  ledger: { attempts, review_corrections: [correction], actions, deliveries, instructions, authorization_grants: grants },
};
const expected = { rounds: 2, reviewersPerRound: 2, reviewerLaunches: 4, coderLaunches: 1 };
assert.deepEqual(evidence.reviewRecoveryProblems(base, expected), []);
assert.deepEqual(evidence.replayProblems(base, structuredClone(base)), []);

// Negative control: a duplicate vote is named by round and reviewer.
const duplicate = structuredClone(base);
duplicate.verdicts.push({ ...duplicate.verdicts[0], id: "v5" });
assert.match(evidence.reviewRecoveryProblems(duplicate, expected).join("; "), /duplicate vote in round round-1 by reviewer-1/);

// A lost launch and a reused launch key are separate failures.
const missing = structuredClone(base);
missing.launches.pop();
assert.match(evidence.reviewRecoveryProblems(missing, expected).join("; "), /expected 4 reviewer launches, found 3/);
const reused = structuredClone(base);
reused.launches[2].session = reused.launches[1].session;
assert.match(evidence.reviewRecoveryProblems(reused, expected).join("; "), /duplicate reviewer launches/);

const replayed = structuredClone(base);
replayed.verdicts.push({ ...replayed.verdicts[0], id: "v6" });
assert.deepEqual(evidence.replayProblems(base, replayed), ["verdicts changed on replay"]);

// Work and spend are replay problems even when launches and votes are unchanged.
const extraReservation = structuredClone(base);
extraReservation.ledger.review_corrections[0].turns.push({
  ...extraReservation.ledger.review_corrections[0].turns[0], ordinal: 2, request_hash: "request-2", receipt_hash: "receipt-2",
});
assert.match(evidence.replayProblems(base, extraReservation).join("; "), /review correction a1 changed on replay: turns/);

const changedAttempt = structuredClone(base);
changedAttempt.ledger.attempts[1].outcome = "failed";
assert.match(evidence.replayProblems(base, changedAttempt).join("; "),
  /attempt a1 changed on replay: outcome "succeeded" -> "failed"/);

// A replacement with the same count is detected by attempt identity.
const replacedAttempt = structuredClone(base);
replacedAttempt.ledger.attempts[1].id = "replacement";
const replaced = evidence.replayProblems(base, replacedAttempt).join("; ");
assert.match(replaced, /attempt a1 disappeared on replay/);
assert.match(replaced, /attempt replacement appeared on replay/);

const newAction = structuredClone(base);
newAction.ledger.actions.push({ ...newAction.ledger.actions[0], id: "action-2", applied_event: "event-2" });
assert.match(evidence.replayProblems(base, newAction).join("; "), /action action-2 appeared on replay/);

const acknowledged = structuredClone(base);
acknowledged.ledger.deliveries[0].acknowledged = false;
assert.match(evidence.replayProblems(base, acknowledged).join("; "), /delivery a0 changed on replay: acknowledged true -> false/);

console.log("PASS simulation helpers reject missing triggers, wrong scenarios and occurrences, duplicate votes and replayed work");
