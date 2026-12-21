import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workflowStatus } from "../tesselate.ts";
import type { Config } from "../tesselate.ts";

const root = mkdtempSync(join(tmpdir(), "tesselate-credential-status-"));
const repo = join(root, "repo");
const state = join(root, "state");
const runId = "11111111-1111-1111-1111-111111111111";
mkdirSync(repo);
mkdirSync(state);
writeFileSync(join(state, "coordinator.sqlite3"), "");
const binary = join(root, "coordinator");
writeFileSync(binary, `#!${process.execPath}
process.stderr.write("tesselate: unauthenticated session\\n");
process.exit(2);
`, { mode: 0o700 });
const supervisor = join(state, "credentials", "session.token");
mkdirSync(join(state, "credentials"), { recursive: true });
writeFileSync(supervisor, "SECRET_TOKEN_VALUE", { mode: 0o600 });
const config: Config = { binary, state_dir: state, workspace_root: root, supervisor_credential_file: supervisor };

try {
  // An empty repository with a lapsed supervisor is not reported as "nothing to
  // see": status names the credential state and the supported recovery.
  const empty = await workflowStatus(config, repo);
  assert.equal(empty.runs.length, 0);
  assert.equal(empty.credential.role, "supervisor");
  assert.equal(empty.credential.state, "expired");
  assert.match(empty.credential.recovery, /tesselate install freehand/);
  assert.match(empty.attention.remedies.join("\n"), /tesselate install freehand/);
  assert.ok(!JSON.stringify(empty).includes("SECRET_TOKEN_VALUE"), "status never echoes the token");

  // A local controller projection is still inspectable, and the report says it is
  // local rather than live coordinator state.
  mkdirSync(join(state, "omp-runs", runId), { recursive: true });
  writeFileSync(join(state, "omp-runs", runId, "record.json"), JSON.stringify({
    version: 1, run_id: runId, repository: repo, project_id: "project", phase: "coding",
    spec: { goal: "bounded fixture goal", acceptance_criteria: "a", constraints: "", validation_command: "true", base_branch: "main" },
    workers: {}, error: "reconciliation-blocked: active or ambiguous worker attempt",
  }));
  const projected = await workflowStatus(config, repo, runId);
  assert.equal(projected.runs.length, 1);
  assert.equal(projected.runs[0].local_projection, true);
  assert.equal(projected.runs[0].state, "stopped");
  assert.equal(projected.runs[0].status.blocked.condition, "the coordinator rejected a stored credential");
  assert.deepEqual(projected.runs[0].status.remedies,
    ["tesselate install freehand", "restore a revoked credential from a private backup"]);
  assert.equal(projected.runs[0].attention.event, "attention.stopped");
  assert.match(projected.runs[0].status.blocked.remedy, /local projection/);
  assert.ok(!JSON.stringify(projected).includes("SECRET_TOKEN_VALUE"));

  // A missing credential is distinct from an expired one and still names install.
  rmSync(supervisor);
  const missing = await workflowStatus(config, repo);
  assert.equal(missing.credential.state, "missing");
  assert.match(missing.credential.detail, /does not exist/);
  assert.match(missing.credential.recovery, /tesselate install freehand/);
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log("credential status passed");
