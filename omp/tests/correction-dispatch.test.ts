import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { approvedCorrectionBrief, hasAppliedCorrectionForDispatch, verifyCorrectionBriefPin } from "../tesselate.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/correction-dispatch.json", import.meta.url), "utf8"));
const proposal = fixture.applied_correction;
const ids: string[] = proposal.finding_groups.flatMap(g => g.finding_ids);
const lane = { task_id: fixture.task_id, last_head: fixture.candidate.commit_id, current_finding_ids: ids };
const initial = {
  version: 1, revisions: [{ revision: fixture.spec_revision, hash: "hash", content: {
    goal: "Correction dispatch", phase: "implementation", requirements: [{ id: "acceptance", acceptance: "preserve scope" }],
    constraints: "No new authority", verification: "node check.cjs", scope: "existing task", references: [],
  } }],
  checkpoints: [{ id: proposal.checkpoint_id, key: "review-complete", reason: "reviews-complete",
    task_id: fixture.task_id, spec_revision: fixture.spec_revision, evidence_version: proposal.evidence_version,
    candidate: fixture.candidate, packet: {}, status: "applied", attempts: 1, proposal }],
  actions: [{ id: fixture.action_id, checkpoint_id: proposal.checkpoint_id, task_id: fixture.task_id,
    spec_revision: fixture.spec_revision, candidate: fixture.candidate, decision: proposal }],
  instructions: [], deliveries: [], resolutions: [],
};
const fresh = () => JSON.parse(JSON.stringify(initial));
const reusable = (state = fresh(), task = lane, repository = fixture.repository_id) =>
  hasAppliedCorrectionForDispatch(state, task, repository);
assert.deepEqual(fixture.failed_packet.reviews, []);
assert.equal(fixture.failed_packet.round, 2);
assert.deepEqual(fixture.rejected_proposal.finding_groups.flatMap(g => g.finding_ids).sort(), [...ids].sort());
assert.equal(new Set(ids).size, ids.length, "captured rejection did not involve duplicate finding IDs");
assert.ok(reusable(), "the original applied correction already authorizes dispatch");

for (const mutate of [
  state => { state.revisions[0].revision++; },
  state => { state.actions[0].spec_revision++; },
  state => { state.actions[0].task_id = "other-task"; },
  state => { state.actions[0].candidate.commit_id = "other-commit"; },
  state => { state.actions[0].candidate.repository_id = "other-repository"; },
  state => { state.actions[0].decision.decision.action = "continue"; },
  state => { state.actions[0].decision.decision.goal = "unapproved correction"; },
  state => { state.actions[0].checkpoint_id = "unknown-checkpoint"; },
  state => { state.checkpoints[0].status = "decided"; },
  state => { state.checkpoints[0].task_id = "other-task"; },
  state => { state.checkpoints[0].spec_revision++; },
  state => { state.checkpoints[0].candidate.commit_id = "other-commit"; },
  state => { state.checkpoints[0].reason = "before-implementation"; },
  state => { state.actions = []; },
]) {
  const state = fresh(); mutate(state);
  assert.equal(reusable(state), false, "stale, unrelated or unapplied authority must not classify a dispatch acknowledgement");
}
assert.equal(reusable(fresh(), { ...lane, last_head: "other-commit" }), false);
assert.equal(reusable(fresh(), { ...lane, current_finding_ids: [...ids, "unknown-finding"] }), false);
assert.equal(reusable(fresh(), { ...lane, current_finding_ids: [] }), false);
assert.equal(reusable(fresh(), lane, "other-repository"), false);

for (const status of ["pending", "running", "needs-human", "failed", "decided"]) {
  for (const task_id of [fixture.task_id, undefined]) {
    const state = fresh();
    state.checkpoints.push({ ...state.checkpoints[0], id: "blocking", task_id, status });
    assert.equal(reusable(state), false, "an unresolved task/global checkpoint must still block reuse");
  }
}
const stopped = fresh();
stopped.checkpoints.push({ ...stopped.checkpoints[0], id: "stop", proposal: { ...proposal, decision: { action: "stop" } } });
assert.equal(reusable(stopped), false);
const unrelated = fresh();
unrelated.checkpoints.push({ ...unrelated.checkpoints[0], id: "unrelated", task_id: "another-task", status: "failed" });
assert.ok(reusable(unrelated), "another task's gate does not change this correction's scope");
const superseded = fresh();
superseded.checkpoints.push({ ...superseded.checkpoints[0], id: "superseded", status: "superseded",
  proposal: { ...proposal, decision: { action: "stop" } } });
assert.ok(reusable(superseded), "superseded decisions do not remain active dispatch gates");
const partial = fresh();
partial.resolutions.push({ action_id: fixture.action_id, finding_ids: [ids[0]] });
assert.ok(reusable(partial), "the remaining approved group can be dispatched without reopening the resolved group");
const resolved = fresh();
resolved.resolutions.push({ action_id: fixture.action_id, finding_ids: ids });
assert.equal(reusable(resolved), false, "resolved findings cannot authorize another correction");
const blockedRetry = fresh();
blockedRetry.checkpoints.push({ ...blockedRetry.checkpoints[0], id: fixture.failed_dispatch.checkpoint_id,
  reason: "before-implementation", status: "failed", packet: fixture.failed_packet });
assert.equal(reusable(blockedRetry), false, "the existing failed production checkpoint is not silently reclassified");
console.log("PASS correction dispatch: captured failure, exact applied authority, scope checks, resolutions and blocked gates");

const pendingLane = { ...lane, phase: "revision" as const, round: 2 };
const dispatch = { ...proposal, checkpoint_id: "current-dispatch", decision: { action: "correct", goal: "Current clarification", required_checks: ["Confirm scope"] }, finding_groups: [] };
const briefState = fresh();
briefState.checkpoints.push({ ...briefState.checkpoints[0], id: dispatch.checkpoint_id, proposal: dispatch });
const brief = (state = briefState, draft = dispatch, candidate = lane.last_head) =>
  approvedCorrectionBrief(state, pendingLane, draft, fixture.repository_id, candidate);
const rendered = JSON.parse(brief()!);
assert.equal(rendered.dispatch_clarification.correction.goal, "Current clarification");
assert.deepEqual(rendered.corrections.flatMap(item => item.finding_groups.flatMap(group => group.finding_ids)).sort(), [...ids].sort());
assert.equal(brief(JSON.parse(JSON.stringify(briefState))), brief(), "restart renders the same approved text");
assert.throws(() => brief(briefState, dispatch, "changed-candidate"), /does not match the approved revision and candidate/);
const invalid = JSON.parse(JSON.stringify(briefState));
invalid.checkpoints[0].status = "superseded";
assert.throws(() => brief(invalid), /has no matching applied checkpoint/);
const continueState = JSON.parse(JSON.stringify(briefState));
const proceed = { ...dispatch, decision: { action: "continue" } };
continueState.checkpoints[1].proposal = proceed;
continueState.resolutions.push({ action_id: fixture.action_id, finding_ids: ids });
continueState.actions.push({ ...continueState.actions[0], id: "stale-clarification", spec_revision: 0, decision: dispatch });
assert.equal(brief(continueState, proceed), undefined, "resolved or older instructions cannot reappear");
const pin = { revision: fixture.spec_revision, round: 2, candidate: lane.last_head, checkpoint_id: dispatch.checkpoint_id, digest: "same" };
verifyCorrectionBriefPin(pin, { ...pin }, lane.task_id);
assert.throws(() => verifyCorrectionBriefPin(pin, { ...pin, digest: "different" }, lane.task_id), /no replacement coder was launched/);
