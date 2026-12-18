import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// A reviewer must never be asked to transcribe an identifier the coordinator holds.
assert.ok(source.includes("review = await bindFindingReferences(record, config, lane, review, reconciliation, label, cwd, i, profile, tools);"),
  "review references are bound before the review is submitted as evidence");
assert.ok(source.includes("Cite prior findings by their ref number; the controller resolves the exact identity."),
  "the reviewer is told to cite a ref");
assert.ok(!/finding_id":"<one value copied/.test(source),
  "the reviewer prompt no longer asks for a copied finding ID");
assert.ok(source.includes("groupOf(item.ref)"), "a ref is resolved against the listed prior findings");
// A malformed footer is a formatting miss on work already committed, so the coder
// is asked once more in place instead of replaying the round.
assert.ok(source.includes("Your previous reply contained no TESSELATE_REGRESSION line."),
  "a footer reply without a footer gets one correction turn");
console.log("PASS finding references");
