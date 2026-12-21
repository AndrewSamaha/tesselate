import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { incompleteReviewFromLog, preserveCoderWorkspace, restoreSalvagedWork, SALVAGE_LIMITS } from "../tesselate.ts";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const root = mkdtempSync(join(tmpdir(), "tesselate-timeout-handoff-"));
try {
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(repo, "tracked.txt"), "base tracked\n");
  writeFileSync(join(repo, "staged.txt"), "base staged\n");
  writeFileSync(join(repo, "deleted.txt"), "remove me\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Base");
  const base = git(repo, "rev-parse", "HEAD");
  const workspace = join(root, "workspace");
  git(repo, "worktree", "add", "-q", "-b", "task", workspace, base);

  writeFileSync(join(workspace, "tracked.txt"), "work in progress\n");
  writeFileSync(join(workspace, "staged.txt"), "staged work in progress\n");
  git(workspace, "add", "staged.txt");
  writeFileSync(join(workspace, "new.txt"), "permitted new file\n");
  rmSync(join(workspace, "deleted.txt"));
  writeFileSync(join(workspace, "ignored.txt"), "not preserved\n");
  writeFileSync(join(workspace, ".env"), "FIXTURE_SECRET=do-not-retain\n");
  writeFileSync(join(workspace, "large.txt"), "x".repeat(SALVAGE_LIMITS.max_file_bytes + 1));
  symlinkSync(join(root, "outside-secret"), join(workspace, "link.txt"));

  const input = { repository: repo, workspace, run_id: "00000000-0000-4000-8000-000000000001",
    task_id: "00000000-0000-4000-8000-000000000002", label: "workflow-build-coder-round-1",
    attempt_id: "00000000-0000-4000-8000-000000000003", base_commit: base,
    artifact_dir: join(root, "run"), captured_at: "2026-12-21T00:00:00.000Z" };
  const salvaged = await preserveCoderWorkspace(input);
  assert.equal(salvaged.status, "preserved");
  if (salvaged.status !== "preserved") throw new Error(salvaged.reason);
  assert.match(salvaged.ref, /^refs\/tesselate\/salvage\//);
  assert.equal(git(repo, "show", `${salvaged.ref}:tracked.txt`), "work in progress");
  assert.equal(git(repo, "show", `${salvaged.ref}:staged.txt`), "staged work in progress");
  assert.equal(git(repo, "show", `${salvaged.ref}:new.txt`), "permitted new file");
  assert.throws(() => git(repo, "cat-file", "-e", `${salvaged.ref}:deleted.txt`));
  for (const absent of ["ignored.txt", ".env", "large.txt", "link.txt"])
    assert.throws(() => git(repo, "cat-file", "-e", `${salvaged.ref}:${absent}`), `${absent} must not be preserved`);
  assert.ok(salvaged.omitted.some(item => item.reason === "private"));
  assert.ok(salvaged.omitted.some(item => item.reason === "oversized"));
  assert.ok(salvaged.omitted.some(item => item.reason === "unsafe"));
  assert.equal(salvaged.complete, false);
  assert.equal(readFileSync(join(workspace, "tracked.txt"), "utf8"), "work in progress\n", "salvage never edits the checkout");
  const manifest = readFileSync(join(root, "run", "salvage", `${input.attempt_id}.json`), "utf8");
  assert.ok(!manifest.includes("FIXTURE_SECRET"), "private content is never copied into the inventory");
  assert.ok(!manifest.includes("work in progress"), "file content is never copied into the inventory");
  const repeated = await preserveCoderWorkspace(input);
  assert.deepEqual(repeated, salvaged, "a repeated capture returns the same immutable checkpoint");
  writeFileSync(join(workspace, "later.txt"), "arrived after the checkpoint\n");
  assert.equal((await preserveCoderWorkspace(input)).status, "blocked", "a later change is never silently folded into an earlier checkpoint");
  rmSync(join(workspace, "later.txt"), { force: true });

  // Restore is idempotent, refuses a dirty target and refuses a changed base.
  git(workspace, "reset", "--hard", base);
  rmSync(join(workspace, "new.txt"), { force: true });
  const firstRestore = restoreSalvagedWork(salvaged);
  assert.deepEqual(firstRestore.restored.sort(), ["new.txt", "staged.txt", "tracked.txt"]);
  assert.deepEqual(firstRestore.deleted, ["deleted.txt"]);
  assert.equal(readFileSync(join(workspace, "tracked.txt"), "utf8"), "work in progress\n");
  assert.equal(existsSync(join(workspace, "deleted.txt")), false);
  const repeatedRestore = restoreSalvagedWork(salvaged);
  assert.deepEqual(repeatedRestore.restored.sort(), ["new.txt", "staged.txt", "tracked.txt"]);
  assert.deepEqual(repeatedRestore.deleted, ["deleted.txt"]);
  git(workspace, "reset", "--hard", base);
  writeFileSync(join(workspace, "new.txt"), "conflicting replacement\n");
  assert.throws(() => restoreSalvagedWork(salvaged), /conflicting changes/);
  assert.equal(readFileSync(join(workspace, "tracked.txt"), "utf8"), "base tracked\n", "a refused restore leaves every target untouched");
  rmSync(join(workspace, "new.txt"), { force: true });
  writeFileSync(join(workspace, "other.txt"), "new commit\n");
  git(workspace, "add", "other.txt");
  git(workspace, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Advance");
  assert.throws(() => restoreSalvagedWork(salvaged), /does not match the captured/);
  console.log("PASS coder salvage preserves staged, tracked and permitted new files, omits policy paths and restores exactly once");
} finally {
  rmSync(root, { recursive: true, force: true });
}

// A capture that cannot read a changed file must block reuse and leave the bytes intact.
{
  const root = mkdtempSync(join(tmpdir(), "tesselate-salvage-failure-"));
  try {
    const repo = join(root, "repo");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "file.txt"), "base\n");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Base");
    const base = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "file.txt"), "unreadable work in progress\n");
    chmodSync(join(repo, "file.txt"), 0o000);
    const blocked = await preserveCoderWorkspace({ repository: repo, workspace: repo,
      run_id: "00000000-0000-4000-8000-000000000011", task_id: "00000000-0000-4000-8000-000000000012",
      label: "coder-round-1", attempt_id: "00000000-0000-4000-8000-000000000013", base_commit: base,
      artifact_dir: join(root, "run") });
    assert.equal(blocked.status, "blocked");
    if (blocked.status !== "blocked") throw new Error("expected a blocked capture");
    assert.equal(blocked.checkout_intact, true);
    assert.match(blocked.reason, /salvage failed/);
    chmodSync(join(repo, "file.txt"), 0o600);
    assert.equal(readFileSync(join(repo, "file.txt"), "utf8"), "unreadable work in progress\n", "the checkout is unchanged");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const valid = 'TESSELATE_PARTIAL {"observations":["read the diff","checked the boundary"],"unverified":["did not rerun the slow test"],"summary":"Two defects remain under review"}';
const parsed = incompleteReviewFromLog(`working\n${valid}\n`);
assert.equal(parsed.status, "incomplete");
assert.deepEqual(parsed.observations, ["read the diff", "checked the boundary"]);
assert.deepEqual(parsed.unverified, ["did not rerun the slow test"]);
assert.ok(parsed.bytes <= 4096 && parsed.hash?.length === 64);
assert.equal(incompleteReviewFromLog("working\n").status, "none_provided");
assert.equal(incompleteReviewFromLog(JSON.stringify({ type: "text", text: valid })).status, "incomplete", "freehand event text is read without treating it as a verdict");
assert.equal(incompleteReviewFromLog('TESSELATE_PARTIAL {"passed":false}').status, "invalid", "a partial may not carry a verdict");
assert.equal(incompleteReviewFromLog(`TESSELATE_PARTIAL {"observations":["${"x".repeat(5000)}"]}`).status, "invalid");
assert.equal(incompleteReviewFromLog('TESSELATE_PARTIAL {"observations":["one"],"unverified":[],"summary":"short"}\nTESSELATE_PARTIAL {"observations":["two"]}').observations[0], "two",
  "the last explicit marker wins");
console.log("PASS incomplete review checkpoints are explicit, bounded and never a verdict; no marker states none was provided");
