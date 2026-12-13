import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { provisioningTuple } from "../tesselate.ts";

test("provisioning approval binds to the configured paths and their contents", () => {
  const repo = mkdtempSync(join(tmpdir(), "tesselate-provisioning-"));
  try {
    mkdirSync(join(repo, "retained"));
    writeFileSync(join(repo, "retained", "snapshot"), "original");
    const paths = ["retained", "optional"];
    const original = provisioningTuple(repo, paths);
    assert.deepEqual(original.present, ["retained"]);
    assert.deepEqual(original.missing, ["optional"]);
    assert.deepEqual(provisioningTuple(repo, paths), original);
    assert.notEqual(provisioningTuple(repo, ["retained"]).tuple, original.tuple);

    writeFileSync(join(repo, "retained", "snapshot"), "modified");
    const modified = provisioningTuple(repo, paths);
    assert.notEqual(modified.tuple, original.tuple);

    writeFileSync(join(repo, "optional"), "now present");
    const added = provisioningTuple(repo, paths);
    assert.notEqual(added.tuple, modified.tuple);
    assert.deepEqual(added.present, paths);
    assert.deepEqual(added.missing, []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
