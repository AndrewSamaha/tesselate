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
const base = { task, rounds, verdicts, launches, ledger: { attempts } };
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

console.log("PASS simulation helpers reject missing triggers, wrong scenarios and occurrences, duplicate votes and replayed work");
