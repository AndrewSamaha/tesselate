import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneRun } from "../tesselate.ts";

const root = mkdtempSync(join(tmpdir(), "tesselate-prune-"));
const repo = join(root, "repo"), state = join(root, "state"), run = "11111111-1111-4111-8111-111111111111";
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
try {
  mkdirSync(repo, { recursive: true });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "base\n");
  git("add", "."); git("-c", "user.name=t", "-c", "user.email=t@e.invalid", "commit", "-qm", "base");
  const head = git("rev-parse", "HEAD").trim();
  const runDir = join(state, "omp-runs", run);
  mkdirSync(runDir, { recursive: true });
  const integration = join(runDir, "integration");
  const coder = join(state, "worktrees", `worker-${run}`);
  const reviewer = join(runDir, "reviewer-0-round-1");
  const foreign = join(state, "worktrees", "someone-elses-checkout");
  for (const path of [integration, coder, reviewer]) git("worktree", "add", "-q", "--detach", path, head);
  writeFileSync(join(coder, "README.md"), "uncommitted local edit\n");
  // A worktree for a different purpose that this run does not own.
  git("worktree", "add", "-q", "--detach", foreign, head);
  const config = { binary: "node", state_dir: state, workspace_root: root, supervisor_credential_file: join(root, "token") };
  writeFileSync(join(runDir, "record.json"), JSON.stringify({
    version: 1, project_id: "p", repository_id: "r", repository: repo, run_id: run, base: head, base_branch: "main",
    branch: "work", integration_dir: integration, spec: {}, phase: "done", round: 1, pending_input: { kind: "select", question: "stale" },
    workers: {
      "workflow-x-coder-round-1": { role: "coder", cwd: coder, log: join(runDir, "coder.log"), session_dir: runDir, finished: true },
      "workflow-x-reviewer-0-round-1": { role: "reviewer", cwd: reviewer, log: join(runDir, "reviewer.log"), session_dir: runDir, finished: true },
    },
  }));
  const canonical = (p: string) => { try { return realpathSync(p); } catch { return p; } };
  const result = pruneRun(config, repo, run);
  assert.equal(result.state, "finished", "a completed run with a stale prompt is still finished");
  assert.ok(result.removed.some(x => x.endsWith("/integration")), "the run integration checkout is removed");
  assert.ok(result.removed.some(x => x.endsWith("/reviewer-0-round-1")), "reviewer checkouts are removed");
  assert.ok(!result.removed.some(x => x.endsWith("/worker-11111111-1111-4111-8111-111111111111")), "a dirty coder checkout is preserved");
  assert.ok(result.skipped.some(entry => canonical(entry.replace(" (uncommitted changes)", "")) === canonical(coder)), "the dirty checkout is reported");
  assert.ok(existsSync(coder), "the dirty checkout still exists");
  assert.ok(existsSync(foreign), "a worktree the run does not own is untouched");
  assert.ok(!existsSync(join(runDir, "record.json")) === false, "run metadata is retained");
  console.log("PASS prune worktrees: removes owned checkouts, preserves dirty and foreign ones");
} finally { rmSync(root, { recursive: true, force: true }); }
