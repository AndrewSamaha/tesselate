import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureProbeDependencies } from "../tesselate.ts";

const root = mkdtempSync(join(tmpdir(), "tesselate-probe-deps-"));
const config = { binary: "node", state_dir: join(root, "state"), workspace_root: root, supervisor_credential_file: join(root, "token") };
try {
  const bare = join(root, "bare");
  mkdirSync(bare, { recursive: true });
  await assert.rejects(ensureProbeDependencies(config, bare), /no lockfile/,
    "a checkout without a lockfile cannot silently run an unprepared regression");

  const prepared = join(root, "prepared");
  mkdirSync(join(prepared, "node_modules/@ast-grep/cli"), { recursive: true });
  writeFileSync(join(prepared, "node_modules/@ast-grep/cli/ast-grep"), "");
  await ensureProbeDependencies(config, prepared);
  assert.ok(readFileSync(join(prepared, "node_modules/@ast-grep/cli/ast-grep"), "utf8") === "",
    "an already-prepared checkout is reused without reinstalling");
  console.log("PASS probe dependencies: reuse prepared checkouts and refuse to guess without a lockfile");
} finally { rmSync(root, { recursive: true, force: true }); }
