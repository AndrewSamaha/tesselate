import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// W4: stored evidence is never shortened. An oversized review is either condensed
// by its author or admitted whole as an artifact and referenced by ID.
assert.ok(!source.includes("export function truncateReview("),
  "the deterministic truncation fallback is gone");
assert.ok(!source.includes("review = truncateReview(review)"),
  "no path replaces a stored review with a shortened copy");
assert.ok(source.includes("it is stored whole and referenced by artifact"),
  "an oversized review is stored whole and referenced");
assert.ok(source.includes("REVIEW_ARTIFACT_LIMIT}-byte evidence ceiling; its assessment is incomplete, not a pass"),
  "a review over the evidence ceiling fails as incomplete rather than being shortened");
assert.ok(source.includes("async function admitReviewArtifacts("),
  "full review bodies are admitted as immutable artifacts");
assert.ok(source.includes("full_artifact_id:artifact?.id ?? null"),
  "a referenced review names the artifact that holds its full body");
assert.ok(source.includes("full_artifact_hash:artifact?.hash ?? null"),
  "the reference carries the hash that admission verified");
assert.ok(source.includes("tier === 0 ? packetReview(r, reviewArtifacts[r.id] ?? null)"),
  "the packet references the full review instead of inlining an unbounded body");
assert.ok(source.includes("supervisionPacketMeasures(spec, packet, identity)"),
  "the complete input, not each review, is measured before opening a checkpoint");
assert.ok(source.includes("supervisionPacketOverflow("),
  "an unrepresentable input names its stage, object, measurement and remedy");
assert.ok(source.includes('outcome: record.validation_execution?.outcome ?? (record.validation_log ? "unverified" : "not_run")'),
  "a packet distinguishes a failed check from one that never ran");
console.log("PASS review size: evidence is stored whole or refused, never truncated");
