import assert from "node:assert/strict";
import { mutateReview } from "./fixtures/review-mutations.cjs";

const original = { passed: true, findings: [], resolved_findings: [{ ref: 1, reason: "evidence" }], summary: "review" };
const copy = structuredClone(original);
assert.deepEqual(mutateReview(original, "omit-empty-findings"), { passed: true, resolved_findings: original.resolved_findings, summary: "review" });
assert.deepEqual(mutateReview(original, "omit-last-assessment").resolved_findings, []);
assert.deepEqual(mutateReview(original, "pass-with-unverified").unverified, ["Browser not checked", "Timing not checked", "Live behavior not checked"]);
const rejected = { ...original, passed: false, findings: [{ evidence: "defect" }] };
assert.equal(mutateReview(rejected, "pass-with-findings").passed, true);
assert.deepEqual(original, copy);
assert.equal(rejected.passed, false);
assert.throws(() => mutateReview(original, "pass-with-findings"), /Expected findings/);
assert.throws(() => mutateReview(rejected, "omit-empty-findings"), /Expected empty findings/);
assert.throws(() => mutateReview({ ...original, resolved_findings: [] }, "omit-last-assessment"), /Expected an assessment/);
assert.throws(() => mutateReview(original, "unknown"), /Unknown review mutation/);
console.log("PASS review mutations preserve originals and reject invalid inputs");
