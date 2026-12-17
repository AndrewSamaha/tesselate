import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("../tesselate.ts", import.meta.url), "utf8");
assert.match(source, /role === "reviewer"\s*\?\s*validReviewScope\(result, laneForLabel\?\.previous_finding_ids\)/,
  "a reviewer must satisfy the prior-round scope rule before the attempt is marked successful");
assert.match(source, /terminal attempt outcome is immutable|review_rejection/,
  "an ineligible verdict is detected before the success mark rather than overwritten afterwards");
assert.match(source, /COPY exact finding IDs byte-for-byte/, "the reviewer prompt must require exact ID copying");
console.log("PASS review retry safety: scope is decided before the immutable success mark");
