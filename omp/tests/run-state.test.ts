import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readApprovals, resumeRecord, runState, writeApproval } from "../tesselate.ts";

const root = mkdtempSync(join(tmpdir(), "tesselate-run-state-"));
const repo = join(root, "repo");
mkdirSync(repo, { recursive: true });
const config = { binary: "node", state_dir: join(root, "state"), workspace_root: root, supervisor_credential_file: join(root, "token") };

try {
  assert.deepEqual(readApprovals(config, repo), {}, "no approvals by default");
  writeApproval(config, repo, "publish:feat/demo", "hash-1", "human");
  assert.equal(readApprovals(config, repo)["publish:feat/demo"].tuple, "hash-1");
  writeApproval(config, repo, "publish:feat/demo", "hash-2", "driver");
  assert.equal(readApprovals(config, repo)["publish:feat/demo"].tuple, "hash-2", "new tuple replaces the remembered capability");
  const approvals = join(config.state_dir, "projects", createHash("sha256").update(repo).digest("hex"), "approvals.json");
  assert.equal(statMode(approvals), 0o600, "approvals file is private");

  const base = (extra: Record<string, unknown> = {}) => ({
    version: 1, project_id: "p", repository_id: "r", repository: repo, run_id: "run", base: "a",
    base_branch: "main", branch: "work", integration_dir: join(root, "integration"), spec: {},
    workers: {}, phase: "coding", round: 0, ...extra,
  }) as never;

  const stopped = base({ phase: "integrating", validation_log: "failed-validation.log", error: "validation failed" });
  const ui = { input: async () => undefined, select: async () => undefined, confirm: async () => false, notify: () => {} };
  // A refused resume must leave the failure state untouched; that is the whole
  // point of the gate. Use fresh records so a later attempt cannot mask it.
  const refused = base({ phase: "integrating", validation_log: "failed-validation.log", error: "validation failed" });
  await assert.rejects(resumeRecord(config, refused, ui), /explicitly attach a driver.*retry=true.*reason/);
  assert.equal((refused as { error: string }).error, "validation failed", "refusal preserves failed run state");
  // Without a driver credential the previous supervisor-authorized retry path is
  // preserved: existing installations must not be stranded by ADR-0013. The retry
  // proceeds past the gate and fails later for unrelated provisioning reasons.
  const legacy = base({ phase: "integrating", validation_log: "failed-validation.log", error: "validation failed" });
  await assert.rejects(resumeRecord(config, legacy, ui, undefined, true, "retry after correcting environment"),
    (error: Error) => !/No driver credential configured/.test(error.message));
  // A driver-configured deployment must decide as an attached driver. Point the
  // driver credential at a file that does not exist, so the failure can only come
  // from driver authorization: an unconfigured or bypassed path would instead fail
  // later with an unrelated provisioning or CLI error.
  // Give this checkout a provisioning policy whose source is missing, so
  // provisioning *always* fails here. That makes the test discriminating in both
  // directions: skipping authorization, or moving it after provisioning, would
  // replace the recorded failure with the provisioning error instead of keeping it.
  const policyDir = join(config.state_dir, "projects", createHash("sha256").update(repo).digest("hex"));
  mkdirSync(policyDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(policyDir, "omp-provisioning.json"), JSON.stringify({
    version: 1, repository: repo, integration: { copy: ["does-not-exist.env"] },
  }), { mode: 0o600 });
  const driverless = { ...config, driver_credential_file: join(root, "missing-driver-token") };
  const gated = base({ phase: "integrating", validation_log: "failed-validation.log", error: "validation failed" });
  await assert.rejects(resumeRecord(driverless, gated, ui, undefined, true, "retry after correcting environment"));
  assert.equal((gated as { error: string }).error, "validation failed",
    "driver authorization runs before provisioning, so the original failure survives");

  assert.equal(runState(base()), "idle", "no process and no pending decision is idle, not a driver decision");
  assert.equal(runState(base({ workers: { coder: { pid: process.pid, finished: false } } })), "running", "a live worker is running");
  assert.equal(runState(base({ pending_input: { kind: "confirm", question: "Approve the exact preview?" } })), "needs-approval", "expected harness question is not a controller crash");
  assert.equal(runState(base({ supervisor_waiting: { checkpoint_id: "checkpoint", spec_revision: 1, evidence_version: "v1", question: "Which behavior?" } })), "needs-approval", "reasoning escalation survives controller exit");
  assert.equal(runState(base({ error: "freehand reviewer exited 1" })), "needs-retry", "transport failure is retryable");
  assert.equal(runState(base({ error: "Coder workspace has uncommitted files" })), "stopped", "manual failure needs a person");
  assert.equal(runState(base({ publish: { status: "needs-approval" } })), "needs-approval");
  assert.equal(runState(base({ phase: "done" })), "finished");
  assert.equal(runState(base({ phase: "done", pending_input: { kind: "select", question: "Stale prompt?" } })), "finished",
    "a completed run is not waiting on a stale harness prompt");
  assert.equal(runState(base({ phase: "done", supervisor_waiting: { checkpoint_id: "stale" } })), "finished",
    "a completed run is not waiting on a stale supervisor checkpoint");
  assert.equal(runState(base({ phase: "done", publish: { status: "needs-approval" } })), "needs-approval",
    "an unapproved publish still needs the person after completion");
  const graph = (extra: Record<string, unknown>) => base({
    graph: { graph: { format: 1, nodes: [{ kind: "choose", id: "pick", role: "pick", brief: "b", alternatives: ["a", "b"], owner: "human" }] },
      results: {}, lanes: {}, min_reviewers: 2, ...extra },
  });
  assert.equal(runState(graph({ waiting: { kind: "batch" } })), "needs-driver");
  assert.equal(runState(graph({ waiting: { kind: "human", node: "pick" } })), "needs-approval");
  const output = base({
    graph: { graph: { format: 1, nodes: [], output: "build" }, results: { build: { commit: "abc", summary: "ok" } }, lanes: {}, min_reviewers: 2 },
  });
  assert.equal(runState(output), "needs-driver", "a resolved output waits for the publish step");
} finally {
  rmSync(root, { recursive: true, force: true });
}

function statMode(path: string): number {
  return statSync(path).mode & 0o777;
}
