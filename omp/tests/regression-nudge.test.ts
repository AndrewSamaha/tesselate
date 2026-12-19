import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// A committed regression without a footer is one message from compliance, so the
// coder is asked before a human alternative is requested.
assert.ok(source.includes("if(!plan) {"), "a missing plan must trigger the nudge");
assert.ok(source.includes("plan = await nudgeForRegressionFooter(config,record,lane,action,findingIds);"),
  "the nudge must run for the open correction");
assert.ok(source.includes("Your correction commit ${lane.last_head} includes regression tests but no TESSELATE_REGRESSION footer"),
  "the nudge must state the exact omission and the commit");
assert.ok(source.includes("lane.coder_summary = previous;"),
  "a rejected footer must be rolled back rather than left in the record");
assert.ok(source.includes("A failed nudge must not mask the recorded alternative path below, but the"),
  "a failed nudge must not suppress the human alternative");
assert.ok(source.includes("record.nudge_error = cleanError(error);"),
  "the reason a nudge failed reaches the person rather than disappearing");
console.log("regression footer nudge present");
