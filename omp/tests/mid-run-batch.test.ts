import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// A driver may append a batch when the run waits for a batch OR when it is blocked on
// a required answer, which is exactly when an exhausted node needs replacing.
assert.ok(source.includes('const awaitingBatch = state.waiting?.kind === "batch" || Boolean(record.pending_input);'),
  "the batch gate must admit a run blocked on its own budget question");
assert.ok(source.includes("if (change.batch !== undefined && record.pending_input)"),
  "a driver batch supersedes the pending budget question");
console.log("mid-run batch gate passed");
