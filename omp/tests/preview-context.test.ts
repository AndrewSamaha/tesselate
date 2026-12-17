import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

assert.ok(source.includes("sameGraph(graph, record.graph.graph) ? {} : {original_graph"),
  "preview context must omit an unchanged original_graph");
assert.ok(source.includes("const original = context.original_graph === undefined ? context.graph : context.original_graph"),
  "apply-time verification must treat an omitted original_graph as unchanged");
console.log("preview context de-duplication present");
