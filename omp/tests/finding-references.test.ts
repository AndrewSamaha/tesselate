import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packetReview } from "../tesselate.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// W2: a reviewer is never asked to transcribe an identifier the coordinator holds.
assert.ok(source.includes("review = await bindFindingReferences(record, config, lane, review, reconciliation, label, cwd, i, profile, tools);"),
  "review references are bound before the review is submitted as evidence");
assert.ok(source.includes("Cite prior findings by their ref number; the controller resolves the exact identity."),
  "the reviewer is told to cite a ref");
assert.ok(!/finding_id":"<one value copied/.test(source),
  "the reviewer prompt no longer asks for a copied finding ID");
assert.ok(source.includes("groupOf(item.ref)"), "a ref is resolved against the listed prior findings");
assert.ok(source.includes("Your previous reply contained no TESSELATE_REGRESSION line."),
  "a footer reply without a footer gets one correction turn");

// W4: the packet carries claims and a reference, and never a shortened body.
const review = {
  id: "review-1", round_id: "round-1", reviewer: "reviewer-1", task_author: "coder",
  required_reviewers: 2, candidate: { repository_id: "repo", commit_id: "a".repeat(40) }, passed: false,
  unverified: ["full suite"], summary: "short summary",
  findings: [{ id: "finding-1", severity: "high", location: "src/a.rs:1", evidence: "evidence", proposed_correction: "fix it" }],
} as unknown as Parameters<typeof packetReview>[0];
const inline = packetReview(review, null);
assert.equal(inline.full_artifact_id, null, "a compact review needs no artifact");
assert.equal(inline.summary, "short summary");
assert.deepEqual(inline.findings.map(finding => finding.location), ["src/a.rs:1"], "location survives");

const huge = { ...review, summary: "s".repeat(8000), findings: review.findings.map(finding => ({ ...finding, evidence: "e".repeat(4000) })) } as unknown as Parameters<typeof packetReview>[0];
const referenced = packetReview(huge, "artifact-1");
assert.equal(referenced.full_artifact_id, "artifact-1", "an oversized review is referenced by artifact");
assert.ok(!("evidence" in referenced.findings[0]), "only the claim is inlined");
assert.ok(referenced.summary.length <= 400, "the inline summary is a claim, not the body");
assert.equal(referenced.findings[0].id, "finding-1", "finding identity survives");
assert.equal(referenced.findings[0].severity, "high", "severity survives");
console.log("PASS finding references and referenced evidence");
