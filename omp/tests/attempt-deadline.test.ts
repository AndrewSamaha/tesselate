import assert from "node:assert/strict";
import { attemptBudget, attemptBudgetPrompt, attemptDeadline, deadlineStatus, effectiveRunDeadline } from "../tesselate.ts";

const startedAt = "2026-12-15T17:25:00.000Z";
const started = Date.parse(startedAt);
const originalNow = Date.now;
try {
  for (const setupDelay of [0, 1, 75, 3_500, 7_200_001]) {
    Date.now = () => started + setupDelay;
    for (const seconds of [20, 120, 1_200, 7_200]) {
      const deadline = attemptDeadline(startedAt, seconds);
      assert.equal(Date.parse(deadline) - started, seconds * 1000);
      assert.equal(deadline, new Date(started + seconds * 1000).toISOString());
    }
    assert.equal(attemptDeadline(startedAt, 7_200, started + 5_000), new Date(started + 5_000).toISOString());
    assert.equal(attemptDeadline(startedAt, 7_200, Infinity, started + 3_000), new Date(started + 3_000).toISOString());
    assert.equal(attemptDeadline(startedAt, 7_200, started + 5_000, started + 3_000), new Date(started + 3_000).toISOString());
    assert.equal(attemptDeadline(startedAt, 7_200, started + 2_000, started + 3_000), new Date(started + 2_000).toISOString());
  }
  Date.now = () => started + 7_200_001;
  assert.ok(Date.parse(attemptDeadline(startedAt, 7_200)) < Date.now());
  assert.ok(Date.parse(attemptDeadline(startedAt, 20, started - 1)) < started);
  assert.throws(() => attemptDeadline("invalid", 7_200), RangeError);
} finally {
  Date.now = originalNow;
}
console.log("PASS attempt deadlines: setup delay, exact two-hour boundary, shorter budgets, run/checkpoint caps and no clock renewal");

const run = {started_at:startedAt, limits:{max_duration_hours:24,max_task_retries:2,max_review_rounds:3}, deadline_extensions:[{hours:48}]};
assert.equal(effectiveRunDeadline(run), started + 72 * 3600_000);
assert.equal(effectiveRunDeadline(), Infinity);
assert.equal(Date.parse(attemptDeadline(new Date(started + 25 * 3600_000).toISOString(), 14_400, effectiveRunDeadline(run))), started + 29 * 3600_000);

const longRun = {started_at:startedAt, limits:{max_duration_hours:24,max_task_retries:2,max_review_rounds:3}, deadline_extensions:[] as Array<{hours:number}>};
const defaultReview = attemptBudget({role:"reviewer", started_at:startedAt, supervision:{enabled:true}, run:longRun, now:started});
assert.equal(defaultReview.limit_seconds, 1_200);
assert.equal(defaultReview.limit_kind, "role");
assert.equal(defaultReview.limit_source, "max_review_seconds");
assert.equal(defaultReview.role_limit_seconds, 1_200);
assert.equal(defaultReview.soft_seconds, 600, "the default soft target stays inside the configured hard deadline");
assert.equal(defaultReview.remaining_seconds_at_dispatch, 1_200);
assert.equal(defaultReview.deadline_at, new Date(started + 1_200_000).toISOString());

const cappedByRun = attemptBudget({role:"reviewer", started_at:startedAt, supervision:{enabled:true},
  run:{started_at:new Date(started - 3_300_000).toISOString(), limits:{max_duration_hours:1,max_task_retries:2,max_review_rounds:3}, deadline_extensions:[]}, now:started});
assert.equal(cappedByRun.limit_seconds, 300, "an earlier run deadline shortens the effective allowance");
assert.equal(cappedByRun.limit_kind, "run");
assert.equal(cappedByRun.limit_source, "run duration limit");
assert.equal(cappedByRun.role_limit_seconds, 1_200);
assert.equal(cappedByRun.deadline_at, new Date(started + 300_000).toISOString());

const cappedByCheckpoint = attemptBudget({role:"supervisor", started_at:startedAt,
  supervision:{enabled:true, max_checkpoint_seconds:60}, run:longRun, now:started,
  checkpoint:{started_at:startedAt, assessment_deadline_at:new Date(started + 30_000).toISOString()}});
assert.equal(cappedByCheckpoint.limit_seconds, 30);
assert.equal(cappedByCheckpoint.limit_kind, "checkpoint");
assert.equal(cappedByCheckpoint.limit_source, "checkpoint assessment window");
assert.equal(cappedByCheckpoint.role_limit_seconds, 60);
assert.equal(cappedByCheckpoint.deadline_at, new Date(started + 30_000).toISOString());

const queuedAt = started + 20_000;
const queued = attemptBudget({role:"reviewer", started_at:new Date(queuedAt).toISOString(),
  supervision:{enabled:true}, run:longRun, now:queuedAt});
assert.equal(queued.limit_seconds, 1_200, "capacity waiting does not shorten the attempt allowance");
assert.equal(queued.remaining_seconds_at_dispatch, 1_200);
assert.equal(queued.deadline_at, new Date(queuedAt + 1_200_000).toISOString());

const extendedRun = {...longRun, review_seconds:14_400, worker_seconds:14_400};
const extendedReview = attemptBudget({role:"reviewer", started_at:startedAt,
  supervision:{enabled:true, max_review_seconds:1_200}, run:extendedRun, now:started});
assert.equal(extendedReview.limit_seconds, 14_400, "an authorized reviewer extension applies to a later attempt");
assert.equal(extendedReview.limit_source, "run.review_seconds");
const extendedCoder = attemptBudget({role:"coder", started_at:startedAt,
  supervision:{enabled:true, max_worker_seconds:7_200}, run:extendedRun, now:started});
assert.equal(extendedCoder.limit_seconds, 7_200, "a coder extension never exceeds the two-hour attempt ceiling");
assert.equal(extendedCoder.limit_source, "two-hour attempt ceiling");

const persisted = attemptBudget({role:"reviewer", started_at:startedAt, supervision:{enabled:true}, run:longRun, now:started + 60_000});
const afterRestart = attemptBudget({role:"reviewer", started_at:startedAt, supervision:{enabled:true}, run:longRun, now:started + 120_000});
assert.equal(afterRestart.deadline_at, persisted.deadline_at, "a restart reads the same immutable cutoff");
assert.equal(afterRestart.limit_seconds, persisted.limit_seconds);
assert.ok(afterRestart.remaining_seconds_at_dispatch < persisted.remaining_seconds_at_dispatch);

const expired = attemptBudget({role:"reviewer", started_at:startedAt, supervision:{enabled:true}, run:longRun, now:started + 1_200_000});
assert.equal(expired.remaining_seconds_at_dispatch, 0, "an expired attempt reports no time remaining");
assert.equal(expired.deadline_at, new Date(started + 1_200_000).toISOString());

const retryStarted = started + 1_300_000;
const retry = attemptBudget({role:"reviewer", started_at:new Date(retryStarted).toISOString(),
  supervision:{enabled:true, max_review_seconds:1_200}, run:extendedRun, now:retryStarted});
assert.equal(retry.limit_seconds, 14_400, "a retried label receives the currently authorized allowance, not the old one");
assert.equal(retry.deadline_at, new Date(retryStarted + 14_400_000).toISOString());
assert.ok(Date.parse(retry.deadline_at) > Date.parse(persisted.deadline_at));

const budget = {...persisted, attempt_id:"attempt-reviewer-1", label:"reviewer-0-round-1"};
const record = {
  spec:{supervision:{enabled:true}},
  workers:{"reviewer-0-round-1":{role:"reviewer", started_at:startedAt,
    attempt:{id:"attempt-reviewer-1", deadline_at:persisted.deadline_at, budget}}},
  capacity_waits:{"reviewer-1-round-1":{role:"reviewer", since:new Date(started + 10_000).toISOString(), reason:"execution-capacity"}},
  driver:{actor_id:"actor", session_id:"session", attached_at:startedAt, detached_at:null},
} as unknown as Parameters<typeof deadlineStatus>[0];
const status = deadlineStatus(record, longRun, started + 60_000);
assert.equal(status.attempts.length, 1);
assert.equal(status.attempts[0].attempt_id, "attempt-reviewer-1");
assert.equal(status.attempts[0].deadline_at, persisted.deadline_at);
assert.equal(status.attempts[0].remaining_seconds, 1_140);
assert.equal(status.attempts[0].limit_kind, "role");
assert.equal(status.attempts[0].limit_source, "max_review_seconds");
assert.equal(status.attempts[0].immutable, true);
assert.equal(status.queued.length, 1);
assert.equal(status.queued[0].waited_seconds, 50);
assert.equal(status.queued[0].expected_limit_seconds, 1_200);
assert.equal(status.queued[0].deadline_if_dispatched_now, new Date(started + 60_000 + 1_200_000).toISOString());
assert.equal(status.prospective.reviewer.limit_seconds, 1_200);
assert.equal(status.prospective.coder.limit_seconds, 7_200);
assert.equal(status.prospective.supervisor.limit_seconds, 120);
assert.equal(status.authority.driver_attached, true);
assert.equal(status.authority.attachment_required, true);
assert.match(status.authority.change_requires, /attached Driver/);
assert.match(status.authority.applies_to, /next invocation/);

const prompt = attemptBudgetPrompt(budget, "/state/attempt.budget.json");
assert.match(prompt, /role reviewer/);
assert.match(prompt, /hard deadline 2026-12-15T17:45:00\.000Z/);
assert.match(prompt, /1200s from max_review_seconds/);
assert.match(prompt, /Soft target 600s/);
assert.match(prompt, /\/state\/attempt\.budget\.json/);
assert.match(prompt, /takes effect only on a later invocation/);
console.log("PASS attempt budgets: default review, run/checkpoint caps, queue delay, authorized extension, restart, expiry, retry and Driver status");
