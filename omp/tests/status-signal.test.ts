import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { attentionSignal, deadlineExtensionNeeded, resumeFeature, statusBlock, workflowStatus } from "../tesselate.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// W5: "nothing is running" is not "the driver owes a decision".
assert.ok(source.includes('return "idle";'),
  "an unsupervised run with no pending decision reports idle");
assert.ok(!source.includes("idle run needs the driver"));

type RunRecord = Parameters<typeof statusBlock>[0];
const record = (extra: Record<string, unknown> = {}) => ({
  run_id: "11111111-1111-1111-1111-111111111111", phase: "coding", workers: {},
  graph: { graph: { format: 1, nodes: [{ kind: "code", id: "build", role: "b", brief: "b" }] }, results: {} },
  ...extra,
}) as unknown as RunRecord;

const idle = statusBlock(record(), "idle", undefined);
assert.equal(idle.blocked?.condition, null, "idle has no blocking condition");
assert.equal(idle.unblocked_by, "no one", "idle unblocks nobody");
assert.deepEqual(idle.remedies, ["resume"], "idle names its remedy");
assert.equal(attentionSignal({ run_id: "r", updated: 1, ...idle }), null, "an idle run raises no attention signal");

const running = statusBlock(record({ workers: { coder: { pid: process.pid, finished: false } } }), "running", undefined);
assert.deepEqual(running.running, ["coder"], "status names the live worker");
assert.equal(attentionSignal({ run_id: "r", updated: 1, ...running }), null, "a running run raises no attention signal");

const approval = statusBlock(record(), "needs-approval", { preview_id: "preview-1" });
assert.equal(approval.blocked?.condition, "a person must decide");
assert.equal(approval.blocked?.object, "preview-1", "the blocked object is named");
assert.equal(approval.unblocked_by, "person");
assert.ok(approval.remedies.length > 0, "the supported remedy is named");
const signal = attentionSignal({ run_id: "run-1", updated: 7, ...approval });
assert.equal(signal?.event, "attention.needs-approval");
assert.equal(signal?.object, "preview-1");
assert.equal(signal?.sequence, 7, "the signal carries a sequence a driver can resume from");

const driver = statusBlock(record(), "needs-driver", { node: "pick" });
assert.equal(driver.blocked?.object, "pick");
assert.equal(driver.unblocked_by, "driver");
assert.equal(attentionSignal({ run_id: "r", updated: 1, ...driver })?.condition, "a driver decision is pending");
const now = Date.parse("2026-12-19T13:00:00Z");
const expiring = { id: record().run_id, status: "active", goal: "deadline fixture", started_at: "2026-12-19T12:00:00Z" };
assert.equal(deadlineExtensionNeeded(expiring, now), true);
assert.equal(deadlineExtensionNeeded(expiring, now - 1), false);
assert.equal(deadlineExtensionNeeded({ ...expiring, deadline_extensions: [{ hours: 1 }] }, now), false);
assert.equal(deadlineExtensionNeeded({ ...expiring, status: "completed" }, now), false);
assert.equal(deadlineExtensionNeeded({ ...expiring, status: "stopped", outcome: { reason: "review round limit reached" } }, now), false);
const stoppedForDuration = { ...expiring, status: "stopped", outcome: { reason: "run duration limit reached" } };
assert.equal(deadlineExtensionNeeded(stoppedForDuration, now), true);
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "tesselate-deadline-status-")));
try {
  const repo = join(sandbox, "repo");
  execFileSync("git", ["init", "-q", repo]);
  const runDir = join(sandbox, "omp-runs", expiring.id);
  mkdirSync(runDir, { recursive: true });
  const pending = { kind: "select", question: "Approve this scope?", choices: ["yes", "no"] };
  const recordFile = join(runDir, "record.json");
  writeFileSync(recordFile, JSON.stringify(record({ version: 1, project_id: "project", repository: repo,
    spec: { goal: expiring.goal, supervision: { enabled: true } }, pending_input: pending })));
  const runFile = join(sandbox, "run.json");
  const binary = join(sandbox, "coordinator");
  writeFileSync(binary, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const run = JSON.parse(fs.readFileSync(${JSON.stringify(runFile)}, 'utf8'));
if (args.includes('project') && args.includes('ensure')) console.log(JSON.stringify({ project_id: 'project' }));
else if (args.includes('tesselate.v1.runs.list')) console.log(JSON.stringify({ items: [run], next_cursor: null }));
else if (args.includes('tesselate.v1.supervision.snapshot')) console.log(JSON.stringify({ revisions: [{revision:1}], checkpoints: [], deliveries: [] }));
else throw Error('Unexpected coordinator request: ' + args.join(' '));
`, { mode: 0o700 });
  const cfg = { binary, workspace_root: sandbox, state_dir: sandbox,
    supervisor_credential_file: "test-supervisor", driver_credential_file: "test-driver" };
  const start = Date.now() - 2 * 3600_000;
  const elapsedStart = new Date(start).toISOString();
  const elapsedDeadline = new Date(start + 3600_000).toISOString();
  const attach = { actor_id: "actor", session_id: "session", attached_at: elapsedStart, detached_at: null };
  const assertBlocked = (entry, remedy = "feature extend") => {
    assert.equal(entry.state, "stopped");
    assert.equal(entry.status.blocked.condition, "the run duration limit was reached");
    assert.equal(entry.status.blocked.object, elapsedDeadline);
    assert.deepEqual(entry.status.remedies, [remedy]);
    assert.deepEqual(entry.attention.remedies, [remedy]);
    assert.deepEqual(entry.waiting, pending, "expiry does not erase a pending choice");
    assert.equal(entry.deadline.effective_at, elapsedDeadline);
    assert.equal(entry.deadline.needs_extension, true);
    assert.equal(entry.deadline.remaining_seconds, 0);
    assert.equal(entry.deadline.expired, true);
    assert.deepEqual(entry.deadline.limiting_budget, { kind: "run", seconds: 0, source: "run duration limit" });
    assert.equal(entry.deadline.authority.attachment_required, true);
    assert.match(entry.deadline.authority.applies_to, /next invocation/);
    assert.match(entry.deadline.authority.serialized, /in-flight attempt/);
    assert.equal(entry.deadline.prospective.reviewer.limit_seconds, 0, "an expired run cannot promise a fresh allowance");
    assert.deepEqual(entry.deadline.attempts, []);
    assert.deepEqual(entry.deadline.queued, []);
  };
  const ui = { input: async () => { throw Error("Unexpected question"); }, select: async () => { throw Error("Unexpected question"); },
    confirm: async () => { throw Error("Unexpected confirmation"); }, notify: () => { throw Error("Unexpected dispatch"); } };
  const originalRecord = readFileSync(recordFile, "utf8");
  for (const run of [expiring, stoppedForDuration]) {
    writeFileSync(runFile, JSON.stringify({ ...run, started_at: elapsedStart, driver: attach }));
    const listed = await workflowStatus(cfg, repo);
    assertBlocked(listed.runs[0]);
    assert.equal(listed.runs[0].deadline.authority.driver_attached, true);
    assertBlocked(await workflowStatus(cfg, repo, expiring.id));
    await assert.rejects(resumeFeature(cfg, repo, ui, expiring.id), /reached its duration limit.*feature extend/);
  }
  writeFileSync(runFile, JSON.stringify({ ...stoppedForDuration, started_at: elapsedStart }));
  const unattached = await workflowStatus(cfg, repo, expiring.id);
  assertBlocked(unattached, "feature attach");
  assert.equal(unattached.deadline.authority.driver_attached, false);
  writeFileSync(runFile, JSON.stringify({ ...expiring, started_at: new Date().toISOString(), driver: attach }));
  const renewed = await workflowStatus(cfg, repo, expiring.id);
  assert.equal(renewed.deadline.authority.driver_attached, true);
  assert.equal(renewed.state, "needs-approval");
  assert.equal(renewed.waiting.question, pending.question);
  assert.equal(renewed.deadline.needs_extension, false);
  assert.equal(readFileSync(recordFile, "utf8"), originalRecord, "inspection and an expired resume do not rewrite the record");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
console.log("PASS status and attention signal, including duration recovery");
