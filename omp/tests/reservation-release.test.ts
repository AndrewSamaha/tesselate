import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// A reservation the controller rejects never owned a process. Keeping the worker
// record would leave a pending attempt that blocks every later repair.
assert.ok(source.includes("await supervisionCommand(config, record, {kind:\"reserve_attempt\""),
  "the reservation command must still be issued");
assert.ok(source.includes("delete record.workers[label];\n        save(record, config);\n        throw error;"),
  "a rejected reservation must drop the worker record");
console.log("reservation release present");
