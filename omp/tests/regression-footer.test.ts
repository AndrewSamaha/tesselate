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
console.log("regression footer inference present");
