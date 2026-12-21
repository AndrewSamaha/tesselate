import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attentionForRun, projectAttentionEvent, replayAttention, workflowStatus } from "../tesselate.ts";
import type { Config, TimelineEvent } from "../tesselate.ts";

const root = mkdtempSync(join(tmpdir(), "tesselate-attention-"));
const state = join(root, "state");
const repo = join(root, "repo");
const runId = "22222222-2222-2222-2222-222222222222";
const otherRun = "33333333-3333-3333-3333-333333333333";
const timestamp = "2026-12-21T00:00:00Z";

mkdirSync(repo);
mkdirSync(join(state, "omp-runs", runId), { recursive: true });
writeFileSync(join(state, "omp-runs", runId, "record.json"), JSON.stringify({
  version: 1, run_id: runId, repository: repo, project_id: "project", phase: "coding",
  spec: { goal: "attention fixture", acceptance_criteria: "a", constraints: "", validation_command: "true", base_branch: "main" },
  workers: {},
}));

const event = (sequence: number, event_type: string, payload: Record<string, unknown>, extra: Partial<TimelineEvent> = {}): TimelineEvent => ({
  schema_version: 1, sequence, event_id: `event-${sequence}`, occurred_at: timestamp,
  actor: { id: "actor-1", role: "supervisor" }, run_id: runId, task_id: "task-1", event_type, payload, ...extra,
});
const fixture = [
  event(11, "human.requested", {
    request_id: "request-1", context: "SECRET_EVIDENCE", question: "SECRET_QUESTION",
    choices: ["approve", "reject"],
  }),
];
const trace = [
  event(1, "run.created", { goal: "SECRET_GOAL" }),
  event(2, "task.submitted", { commits: [{ repository_id: "repo-1", commit_id: "a".repeat(40) }], summary: "SECRET_SUMMARY" }),
  event(3, "review.submitted", { round_id: "round-1", review_id: "review-1", passed: true, finding_count: 0 }),
  ...fixture,
  event(12, "human.resolved", { request_id: "request-1", resolution: { reason: "SECRET_REASON" } }),
  event(13, "run.completed", { reviewed_commits: [], outstanding_integration_steps: [] }),
];
const page = (items: TimelineEvent[], next_cursor: string | null) => ({ items, next_cursor });

const binary = join(root, "coordinator");
writeFileSync(binary, `#!${process.execPath}
const op = process.argv.find(value => value.startsWith("tesselate.v1.")) || "";
const params = JSON.parse(process.argv[process.argv.indexOf("--params") + 1] || "{}");
const print = value => process.stdout.write(JSON.stringify(value) + "\\n");
const fixture = ${JSON.stringify(fixture)};
const trace = ${JSON.stringify(trace)};
if (op.endsWith("timeline.head")) print({ sequence: 10, cursor: "cursor-10" });
else if (op.endsWith("runs.list")) print({ items: [{ id: ${JSON.stringify(runId)}, status: "active", goal: "attention fixture", driver: null }], next_cursor: null });
else if (op.endsWith("supervision.snapshot")) print(null);
else if (op.endsWith("timeline.read")) print({ items: trace, next_cursor: "cursor-trace" });
else if (op.endsWith("timeline.wait")) {
  if (params.after === "bogus") { process.stderr.write("invalid params: unknown event cursor\\n"); process.exit(2); }
  if (params.after === "cursor-10" && params.timeout_ms > 0) print({ items: fixture, next_cursor: "cursor-11" });
  else print({ items: [], next_cursor: null });
} else { process.stderr.write("unexpected operation " + op + "\\n"); process.exit(2); }
`, { mode: 0o700 });
chmodSync(binary, 0o700);

const config: Config = { binary, state_dir: state, workspace_root: root,
  supervisor_credential_file: join(state, "credentials", "supervisor.token") };
mkdirSync(join(state, "credentials"), { recursive: true });
writeFileSync(config.supervisor_credential_file, "PRIVATE_TOKEN", { mode: 0o600 });

try {
  // Status captures a durable head cursor before assembling its snapshot. The
  // signal uses the authoritative sequence, not the local record's mtime.
  const status = await workflowStatus(config, repo, runId);
  const run = status;
  assert.deepEqual(run.attention_cursor, { sequence: 10, cursor: "cursor-10" });
  assert.equal(run.state, "idle");
  assert.equal(run.attention, null, "a quiet idle run raises no attention signal");

  // The first wait takes the cursor from that snapshot, then blocks on the next
  // relevant transition. A decision is distinct from evidence or completion.
  const next = await attentionForRun(config, repo, runId, { timeoutSeconds: 1 });
  assert.equal(next.cursor, "cursor-11");
  assert.equal(next.timed_out, false);
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].kind, "approval");
  assert.equal(next.events[0].transition, "human.requested");
  assert.equal(next.events[0].object, "request-1");
  assert.equal(next.events[0].unblocked_by, "person");
  assert.deepEqual(next.events[0].remedies, ["feature resolve", "feature status"]);
  assert.equal(next.events[0].links.request_id, "request-1");
  assert.equal(next.events[0].attention, true);

  // Repeating the same cursor replays the same transition by identity; replay
  // is a read, so it cannot double-spend an approval or trigger an action.
  const replay = await attentionForRun(config, repo, runId, { cursor: "cursor-10", timeoutSeconds: 1 });
  assert.deepEqual(replay.events.map(item => item.event_id), next.events.map(item => item.event_id));
  assert.deepEqual(replay.events.map(item => item.sequence), next.events.map(item => item.sequence));

  // A cursor from a local projection or an unknown token is refused instead of
  // silently skipping transitions. Resynchronization is an explicit status read.
  await assert.rejects(attentionForRun(config, repo, runId, { cursor: "bogus", timeoutSeconds: 1 }),
    /unknown event cursor/);

  // Timeout and cancellation return the durable cursor the caller can reuse.
  const timed = await attentionForRun(config, repo, runId, { cursor: "cursor-timeout", timeoutSeconds: 0 });
  assert.equal(timed.timed_out, true);
  assert.equal(timed.cursor, "cursor-timeout");
  assert.deepEqual(timed.events, []);
  const controller = new AbortController();
  controller.abort();
  const cancelled = await attentionForRun(config, repo, runId, { cursor: "cursor-cancel", timeoutSeconds: 10 }, controller.signal);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.cursor, "cursor-cancel");
  assert.deepEqual(cancelled.events, []);

  // Replay reconstructs request -> candidate -> evidence -> decision -> completion
  // from attributed event links. Private evidence, questions, reasons and goals
  // never cross the notification boundary.
  const history = await replayAttention(config, repo, runId, 100, true);
  assert.deepEqual(history.events.map(item => item.kind),
    ["request", "candidate", "evidence", "approval", "decision", "completed"]);
  assert.equal(history.events[1].links.candidate, "a".repeat(40));
  assert.equal(history.events[2].links.review_id, "review-1");
  assert.equal(history.events[3].links.request_id, "request-1");
  assert.equal(history.events.every(item => item.actor?.id === "actor-1"), true);
  const encoded = JSON.stringify(history);
  for (const secret of ["PRIVATE_TOKEN", "SECRET_EVIDENCE", "SECRET_QUESTION", "SECRET_GOAL", "SECRET_SUMMARY", "SECRET_REASON"]) {
    assert.ok(!encoded.includes(secret), `notification stream does not expose ${secret}`);
  }

  // Scoped projection drops another run's event; concurrent subscriptions cannot
  // cross-deliver even though the cursor is a global sequence.
  const foreign = event(20, "human.requested", { request_id: "foreign" }, { run_id: otherRun });
  assert.equal(projectAttentionEvent(foreign, runId), null);
  const own = projectAttentionEvent(event(21, "run.limit_reached", { reason: "review round limit reached" }), runId)!;
  assert.equal(own.kind, "exhaustion");
  assert.equal(own.attention, true);
  assert.deepEqual(own.remedies, ["feature status", "feature extend", "feature resume"]);
  const stall = projectAttentionEvent(event(22, "worker.attempt_finished", { attempt_id: "attempt-1", outcome: "timed_out" }), runId)!;
  assert.equal(stall.kind, "stall");
  assert.equal(stall.object, "attempt-1");
  const stopped = projectAttentionEvent(event(23, "run.limit_expired", { reason: "run duration limit was reached" }), runId)!;
  assert.equal(stopped.kind, "stopped");
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log("attention stream passed");
