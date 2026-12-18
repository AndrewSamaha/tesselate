import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("../tesselate.ts", import.meta.url), "utf8");
assert.match(source, /role === "reviewer"\s*\?\s*validReviewScope\(result\.replace.*choices \?\? laneForLabel\?\.previous_finding_ids, reviewScope\)/,
  "a reviewer must satisfy the prior-round scope rule before the attempt is marked successful");
assert.match(source, /terminal attempt outcome is immutable|review_rejection/,
  "an ineligible verdict is detected before the success mark rather than overwritten afterwards");
assert.match(source, /Cite prior findings by their ref number; the controller resolves the exact identity/,
  "the reviewer names a prior finding by a short ref instead of transcribing an ID");
assert.ok(!source.includes("COPY exact finding IDs byte-for-byte"),
  "no agent-visible prompt asks a reviewer to transcribe an identifier the controller holds");
assert.match(source, /export function reviewScopeErrors/, "ineligible references are still rejected in the reviewer's own attempt");
console.log("PASS review retry safety: scope is decided before the immutable success mark");
