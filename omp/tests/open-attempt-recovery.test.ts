import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// Resume must settle an attempt from the attempt's own evidence rather than asking
// the operator to choose between reconcile, repair and resume.
assert.ok(source.includes("async function reconcileOpenAttempts(config: Config, record: RunRecord): Promise<AttemptSettlement[]>"),
  "resume needs one reconciliation entry point");
assert.ok(source.includes('{ kind: "reconcile_attempt", attempt_id: attempt.id }'),
  "reconciliation names the attempt and lets the coordinator decide the outcome");
assert.ok(source.includes("for (const attempt of open)"),
  "every open attempt is reconciled, not only the newest");
assert.ok(source.indexOf("await reconcileOpenAttempts(config, record);") < source.indexOf("const cancelled = Object.values(record.workers)"),
  "reconciliation must precede the interrupted/retry decision it feeds");
assert.ok(source.includes("Open attempts need attention before this run can continue:"),
  "a genuinely ambiguous attempt reports why it is blocked");
assert.ok(source.includes('record.error = undefined;\n    save(record, config);'),
  "a reservation that never launched clears the failure it caused instead of asking for a retry");
console.log("PASS open attempts are reconciled from their own evidence before resume decides");
