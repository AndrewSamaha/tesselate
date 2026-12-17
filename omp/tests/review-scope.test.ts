import assert from "node:assert/strict";
import { validReviewScope } from "../tesselate.ts";

const review = (resolved: Array<{ finding_id: string; reason: string }>) => JSON.stringify({
  passed: true, summary: "verified", findings: [], unverified: [], resolved_findings: resolved,
});
const prior = ["f1", "f2"];
assert.ok(validReviewScope(review([{ finding_id: "f1", reason: "inspected the fix" }]), prior), "prior-round findings are valid reconciliation");
assert.ok(validReviewScope(review([]), prior), "a pass need not claim every prior finding");
assert.ok(!validReviewScope(review([{ finding_id: "f3", reason: "typo" }]), prior), "unknown or mistyped IDs are rejected");
assert.ok(!validReviewScope(review([{ finding_id: "f1", reason: "a" }, { finding_id: "f1", reason: "b" }]), prior), "duplicate IDs are rejected");
assert.ok(!validReviewScope(review([{ finding_id: "f1", reason: " " }]), prior), "blank assessments are rejected");
assert.ok(!validReviewScope('{"passed":true}', prior), "malformed reviews are rejected");
console.log("PASS review scope: only unique prior-round findings may be reconciled");
