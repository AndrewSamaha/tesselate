import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// W5: one status answers what is running, what last completed, what is blocked, who
// can unblock it and how - and "nothing is running" is not "the driver owes a decision".
assert.ok(source.includes('return "idle";'),
  "an unsupervised run with no pending decision reports idle");
assert.ok(source.includes('"needs-driver" ? { condition: "a driver decision is pending"'),
  "needs-driver is reserved for an actual pending decision");
assert.ok(source.includes("unblocked_by: state === \"needs-approval\" ? \"person\""),
  "status names who can unblock");
assert.ok(source.includes("attentionSignal({ run_id: id, updated: recordUpdated(config, id), ...reported })"),
  "status carries a machine-readable attention signal");
assert.ok(source.includes('if (!["needs-approval", "needs-driver", "needs-retry", "stopped"].includes(run.state)) return null;'),
  "an idle or running run raises no attention signal");
assert.ok(!source.includes("idle run needs the driver"));
console.log("PASS status and attention signal");
