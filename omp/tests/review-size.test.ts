import assert from "node:assert/strict";
import { reviewBytes, truncateReview } from "../tesselate.ts";

const review = (evidence: string) => ({
  passed: false,
  summary: "review",
  findings: [
    { severity: "high", location: "src/movement.rs:11", evidence, proposed_correction: "Use the discrete-exact cap." },
    { severity: "low", location: "src/lib.rs:83", evidence: "unused", proposed_correction: "Remove it." },
  ],
  unverified: ["pnpm checks not run"],
});

const long = review("x".repeat(6000));
const truncated = truncateReview(long);

assert.ok(reviewBytes(long) > 4096, "fixture must start over the limit");
assert.ok(reviewBytes(truncated) <= 4096, "truncation must reach the limit");
assert.equal(truncated.passed, false, "verdict must not change");
assert.equal(truncated.findings.length, long.findings.length, "findings must not be dropped");
assert.deepEqual(truncated.findings.map(f => f.location), long.findings.map(f => f.location), "locations must survive");
assert.deepEqual(truncated.findings.map(f => f.severity), long.findings.map(f => f.severity), "severities must survive");
assert.equal(truncated.unverified?.length, 1, "unverified items must survive");

const small = review("short");
assert.equal(truncateReview(small), small, "a review within budget is returned unchanged");
console.log("review size handling passed");
