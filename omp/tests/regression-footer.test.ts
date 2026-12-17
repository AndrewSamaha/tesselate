import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");
assert.ok(!source.includes('"action_id":"the supplied correction action ID"'),
  "the literal placeholder must not reach a coder prompt");
assert.ok(source.includes("copying the action_id verbatim from the list below: ${regressionActionHint}"),
  "the prompt must interpolate the real action IDs");
console.log("regression footer interpolation present");
