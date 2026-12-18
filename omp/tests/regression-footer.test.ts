import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

assert.ok(!source.includes('"action_id":"the supplied correction action ID"'),
  "the literal placeholder must not reach a coder prompt");
assert.ok(source.includes("Omit action_id; Tesselate attributes the regression to the open correction itself"),
  "the prompt must state that action_id is optional");
assert.ok(source.includes("const openActions=(state.actions ?? []).filter"),
  "registration must infer the attribution from open corrections");
assert.ok(source.includes("if (raw.action_id !== undefined && !openActionIds.has(raw.action_id))"),
  "a supplied action_id is still validated");

// Only a test the correction adds can be overlaid on the pre-fix source. Offering a
// file that already existed at the candidate makes the footer fail for a reason
// unrelated to the finding, which cost a whole coder round.
assert.ok(source.includes("const listRegressions = (sha: string) =>"),
  "the footer offer must compare both commits");
assert.ok(source.includes('.filter(line => !before.includes(line));'),
  "a footer must only be offered for regressions new relative to the correction candidate");
assert.ok(source.includes("adds no new .tesselate-regressions test relative to"),
  "a footer request that cannot be satisfied names why instead of asking the coder");
// A footer that omits action_id is attributed to the correction the controller is
// asking about, not to whichever open correction happens to come first.
assert.ok(source.includes("async function registerRegressionPlans(config:Config,record:RunRecord,lane:TaskLane,preferredActionId?:string)"),
  "registration accepts the correction under correction");
assert.ok(source.includes("const preferred = preferredActionId === undefined ? undefined"),
  "the preferred correction is resolved before falling back");
assert.ok(source.includes("await registerRegressionPlans(config, record, lane, action.id);"),
  "the footer nudge attributes its footers to the correction it was invoked for");
console.log("regression footer inference present");
