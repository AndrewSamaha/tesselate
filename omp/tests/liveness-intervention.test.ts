import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attemptLivenessAssessment, inspectWorker, interveneRun, LIVENESS_LIMITS, livenessStatus,
  livenessSummary, refreshLiveness, refreshWorkerLiveness,
} from "../tesselate.ts";

const root = mkdtempSync(join(tmpdir(), "tesselate-liveness-"));
const repo = join(root, "repo");
const state = join(root, "state");
mkdirSync(repo, { recursive: true });
mkdirSync(state, { recursive: true });
execFileSync("git", ["init", "-q", "-b", "main", repo]);
writeFileSync(join(repo, "base.txt"), "base\n");
execFileSync("git", ["-C", repo, "add", "."]);
execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Base"]);
const base = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const now = Date.parse("2026-12-21T18:00:00.000Z");
const started = new Date(now - 400_000).toISOString();
const deadline = new Date(now + 600_000).toISOString();
const config = { binary: join(root, "missing-coordinator"), state_dir: state, workspace_root: root,
  supervisor_credential_file: "supervisor-token" } as never;

const attempt = (extra: Record<string, unknown> = {}) => ({
  id: "attempt-coder-1", model: "provider/model-a", started_at: started, deadline_at: deadline,
  budget: { limit_seconds: 1_000, started_at: started, deadline_at: deadline, role: "coder" },
  start_head: base, progress_baseline_at: started, receipt: join(root, "coder.receipt.json"),
  ...extra,
});
const worker = (extra: Record<string, unknown> = {}) => ({
  role: "coder", cwd: repo, log: join(root, "coder.log"), session_dir: join(root, "session"),
  pid: process.pid, started_at: started, attempt: attempt(), ...extra,
});
const record = (extra: Record<string, unknown> = {}) => ({
  version: 1, project_id: "project", repository_id: "repo", repository: repo, run_id: "run-1",
  base, base_branch: "main", branch: "work", integration_dir: join(root, "integration"),
  spec: { goal: "g", acceptance_criteria: "a", constraints: "c", validation_command: "true", base_branch: "main",
    supervision: { enabled: true, stall_warning_fraction: 0.35 } },
  workers: { coder: worker() }, phase: "coding", round: 1, ...extra,
}) as never;
const writeLog = (lines: unknown[]) => {
  writeFileSync(join(root, "coder.log"), lines.map(line => JSON.stringify(line)).join("\n") + "\n");
  const old = new Date(now - 400_000);
  execFileSync("touch", ["-d", old.toISOString(), join(root, "coder.log")]);
};
const tool = (type: string, name: string, extra: Record<string, unknown> = {}) =>
  ({ type, toolName: name, at: new Date(now - 20_000).toISOString(), ...extra });

try {
  // A chatty log resets nothing: only meaningful evidence advances the warning clock.
  writeLog(Array.from({ length: 40 }, (_, index) => index % 2
    ? tool("tool_end", "read", { exitCode: 0 })
    : tool("tool_start", "read")));
  const chatty = attemptLivenessAssessment(record(), "coder", worker(), now);
  assert.equal(chatty.progress.status, "none-recorded", "tool chatter is not progress");
  assert.equal(chatty.stall.warning, true, "a chatty coder without evidence is stalled");
  assert.equal(chatty.stall.threshold_seconds, 350, "the warning is bounded relative to the attempt allowance");
  assert.equal(chatty.stall.reason, "no-progress-evidence");
  const persisted = record();
  const first = await refreshWorkerLiveness(config, persisted, "coder", now);
  assert.equal(first?.stall.warning, true);
  assert.ok((persisted as any).workers.coder.attempt.stall_warning?.id);
  const notified: string[] = [];
  const ui = { notify: (message: string) => notified.push(message) } as never;
  await refreshLiveness(config, persisted, ui);
  await refreshLiveness(config, persisted, ui);
  assert.equal(notified.length, 0, "a persisted warning is not re-alerted on restart or the next tick");
  // Append more chatter; the warning epoch and elapsed evidence do not reset.
  const before = (persisted as any).workers.coder.attempt.stall_warning.id;
  writeFileSync(join(root, "coder.log"), "not json\n".repeat(200), { flag: "a" });
  const chatter = await refreshWorkerLiveness(config, persisted, "coder", now + 60_000);
  assert.equal(chatter?.progress.status, "none-recorded");
  assert.equal((persisted as any).workers.coder.attempt.stall_warning.id, before,
    "log growth cannot create a new progress epoch");

  // A quiet worker that commits is advancing.
  writeLog([{ type: "session", at: new Date(now - 300_000).toISOString() }]);
  writeFileSync(join(repo, "feature.txt"), "done\n");
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Checkpoint"]);
  const advancingRecord = record();
  const advancing = await refreshWorkerLiveness(config, advancingRecord, "coder", now);
  assert.equal(advancing?.progress.latest?.kind, "checkpoint_commit");
  assert.equal(advancing?.progress.latest?.source, "observed");
  assert.equal(advancing?.stall.warning, false, "a quiet commit advances the attempt");
  assert.match(livenessSummary(advancing!), /last progress/);

  // A long-running check is visible and suppresses the warning without becoming progress.
  const checkRecord = record({ workers: { coder: worker({ attempt: attempt({ start_head: execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() }) }) } });
  writeLog([{ type: "tool_start", toolName: "bash", input: { command: "npm test" }, at: new Date(now - 120_000).toISOString() }]);
  const checking = attemptLivenessAssessment(checkRecord, "coder", (checkRecord as any).workers.coder, now);
  assert.equal(checking.liveness.active_check?.tool, "bash");
  assert.ok((checking.liveness.active_check?.age_seconds ?? 0) >= 120);
  assert.equal(checking.stall.warning, false);
  assert.equal(checking.stall.state, "suppressed");
  assert.equal(checking.stall.reason, "active-long-check");
  assert.match(livenessSummary(checking), /check in progress/);

  // A completed check is observed progress and leaves the active check visible.
  writeLog([
    { type: "tool_start", toolName: "bash", input: { command: "cargo test" }, at: new Date(now - 90_000).toISOString() },
    { type: "tool_end", toolName: "bash", input: { command: "cargo test" }, exitCode: 0, at: new Date(now - 20_000).toISOString() },
  ]);
  const checked = attemptLivenessAssessment(checkRecord, "coder", (checkRecord as any).workers.coder, now);
  assert.equal(checked.progress.latest?.kind, "completed_check");
  assert.equal(checked.progress.latest?.source, "observed");
  assert.equal(checked.liveness.active_check, null);
  assert.equal(checked.stall.warning, false);

  // Ambiguous identity is never cancellable, and no PID is signalled.
  writeLog([]);
  const head = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const ambiguous = record({ workers: { coder: worker({ attempt: attempt({ start_head: head }) }) } });
  const inspected = inspectWorker(ambiguous, "coder", now);
  assert.equal(inspected.liveness.process_identity, "unverified-observation");
  assert.equal(inspected.cancellable, false, "a PID we did not spawn is not a verified owned process");
  assert.ok(!inspected.remedies.includes("cancel"));
  const live = livenessStatus(ambiguous, now);
  assert.equal(live.attempts[0].stall.warning, true);
  assert.equal(live.attempts[0].progress.status, "none-recorded");

  // Unauthorized intervention is refused before any controller command or signal.
  const unattached = record();
  await assert.rejects(interveneRun(config, unattached, { worker: "coder", kind: "narrow", reason: "Quiet down" }),
    /Attach a configured Driver/);
  const driverConfig = { ...config, driver_credential_file: "driver-token" } as never;
  const attached = record({ driver: { actor_id: "actor-1", session_id: "session-1", attached_at: started, detached_at: null } });
  await assert.rejects(interveneRun(driverConfig, attached, { worker: "coder", kind: "cancel" }),
    /Supply a reason/);
  assert.equal((attached as any).interventions, undefined, "a refused action writes no audit record");
  await assert.rejects(interveneRun(({ ...config, driver_credential_file: "driver-token" } as never), attached,
    { worker: "coder", kind: "replace", reason: "bounded replacement", model: "provider/model-b" }),
    /requires a terminal attempt/);

  // An authorized replacement records lineage and spent allowance, preserves WIP,
  // and does not launch or reset anything.
  writeFileSync(join(repo, "wip.txt"), "uncommitted work\n");
  const terminal = record({
    driver: { actor_id: "actor-1", session_id: "session-1", attached_at: started, detached_at: null },
    failed_worker_attempts: { coder: 1 },
    salvaged_work: {},
    workers: { coder: worker({ pid: undefined, finished: true,
      attempt: attempt({ result: { outcome: "interrupted" }, finished_at: started }) }) },
  });
  const replaced = await interveneRun(driverConfig, terminal, { worker: "coder", kind: "replace",
    reason: "The old model did not advance", human_source: "human approved scoped retry",
    model: "provider/model-b" });
  assert.equal(replaced.status, "authorized");
  assert.equal((terminal as any).worker_overrides.coder.model, "provider/model-b");
  assert.equal((terminal as any).interventions.at(-1).from_attempt_id, "attempt-coder-1");
  assert.equal((terminal as any).interventions.at(-1).spent.attempts, 1);
  assert.equal((terminal as any).interventions.at(-1).approvals.driver_attached, true);
  assert.ok((terminal as any).salvaged_work["attempt-coder-1"].status === "preserved",
    "coder WIP is checkpointed before a replacement is authorized");
  assert.equal((terminal as any).failed_worker_attempts.coder, 1, "the spent allowance is never silently reset");
  assert.equal((terminal as any).workers.coder.attempt.result.outcome, "interrupted", "the original outcome is unchanged");
  await assert.rejects(interveneRun(driverConfig, terminal, { worker: "coder", kind: "replace",
    reason: "duplicate", model: "provider/model-c" }), /already authorized/);

  // Unknown progress is not proof of a stall.
  const unknown = record({ workers: { coder: worker({ attempt: attempt({ start_head: undefined, progress_baseline_at: undefined }) }) } });
  const unknownAssessment = attemptLivenessAssessment(unknown, "coder", (unknown as any).workers.coder, now);
  assert.equal(unknownAssessment.progress.status, "insufficient-evidence");
  assert.equal(unknownAssessment.stall.warning, false);
  assert.equal(unknownAssessment.stall.state, "insufficient-evidence");

  // Queue time is reported separately and never measured as execution.
  const queued = livenessStatus(record({ workers: {},
    capacity_waits: { coder: { role: "coder", since: new Date(now - 30_000).toISOString(), reason: "execution-capacity" } } }), now);
  assert.equal(queued.queued.length, 1);
  assert.equal(queued.queued[0].execution_started, false);
  assert.equal(queued.queued[0].waited_seconds, 30);
  assert.equal(queued.warnings.length, 0);

  assert.equal(LIVENESS_LIMITS.long_check_seconds, 30);
  assert.ok(statSync(join(root, "coder.log")).size > 0);
  console.log("PASS liveness is separate from progress; chatty stalls, quiet commits, long checks, ambiguous identity, unauthorized intervention and replacement lineage are covered");
} finally {
  rmSync(root, { recursive: true, force: true });
}
