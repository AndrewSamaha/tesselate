import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// W3: a plan edit changes what runs, never what is required, how long is allowed,
// or whether an unreviewed node counts as reviewed.
assert.ok(source.includes("checkGraphReviewPolicy(graph, state.min_reviewers);"),
  "a reshaped graph is still checked against project review policy");
assert.ok(source.includes("not independently reviewed - the graph declares no reviewers for this node"),
  "an exempt code node is reported as not independently reviewed, not as passing");
assert.ok(source.includes("const exempt = (record.graph?.graph.nodes ?? []).filter(node => node.kind === \"code\" && node.reviews === \"none\")"),
  "the completion summary names any node whose work was never independently reviewed");
assert.ok(source.includes("Append a batch only while the run is waiting for its next batch or a required answer."),
  "a plan edit is only accepted at a batch or blocked boundary, so it cannot discard live work");
console.log("PASS plan edits are separate from policy and acceptance, and unreviewed work is labelled");
