import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

assert.ok(source.includes("min_independent_reviewers:request.min_independent_reviewers ?? null"),
  "the driver may set the review quorum per run");
assert.ok(source.includes("max_review_rounds:request.max_review_rounds ?? null"),
  "the driver may set review rounds per run");
assert.ok(source.includes("max_task_retries:request.max_task_retries ?? null"),
  "the driver may set task retries per run");
assert.ok(source.includes("max_concurrent_assignments:request.max_concurrent_assignments ?? null"),
  "the driver may set concurrency per run");
console.log("run policy override surface present");
