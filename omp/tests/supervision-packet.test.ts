import assert from "node:assert/strict";
import { compactPacketReview, compactResolutionLedger, packetReview, supervisionPacketMeasures,
  supervisionPacketOverflow, supervisionPrompt, SUPERVISION_INPUT_LIMIT,
  SUPERVISION_RETRIEVAL_RESERVE } from "../tesselate.ts";
import type { CompactResolutionLedger, ReviewInput, SupervisorPacketReview } from "../tesselate.ts";

// The production packet measures (specification, packet) natively and the exact
// supervisor prompt, including the retrieval reserve, before anything is opened.
const spec = {
  revision: 1, hash: "spec-hash",
  content: { goal: "Write feature.txt", phase: "implementation",
    requirements: [{ id: "acceptance", acceptance: "feature.txt is committed" }],
    constraints: "No shared services", verification: "node verify-feature.cjs",
    scope: "feature.txt", references: [] },
};
const sha = "a".repeat(40);
const candidate = { repository_id: "repo-1", commit_id: sha };
const artifact = (index: number) => ({ id: `artifact-${index}`, hash: `${index}`.repeat(64).slice(0, 64), bytes: 12288 });

type Finding = ReviewInput["findings"][number];
const finding = (index: number, location: string): Finding => ({
  id: `finding-${index}`, severity: index % 2 ? "medium" : "high", location,
  evidence: `The recorded behavior at ${location} overshoots the accepted bound; detailed measured evidence ${index} `.repeat(12),
  proposed_correction: `Apply correction ${index} and add the regression at ${location}.`,
});
const review = (index: number, findings: Finding[], resolved: number, required = 3): ReviewInput => ({
  id: `review-${index}`, task_id: "task-1", round_id: "round-1", reviewer: `reviewer-${index}`,
  task_author: "coder", required_reviewers: required, candidate, passed: false,
  summary: `Reviewer ${index} rejects the submitted candidate on the listed findings. `.repeat(8),
  resolved_findings: Array.from({ length: resolved }, (_, position) => ({
    finding_id: `prior-finding-${position}`, ref: position + 1,
    reason: `Independently re-ran the recorded correction ${position} and checked the disposition ${position} `.repeat(6),
  })),
  findings,
} as ReviewInput);

const resolutionsFor = (findingIds: string[], action = "action-foundation") =>
  findingIds.map((finding_id, index) => ({ action_id: action, candidate, finding_ids: [finding_id],
    evidence_ids: [`evidence-${index % 3}`] }));
const packet = (reviews: SupervisorPacketReview[], resolutions: CompactResolutionLedger,
  extra: Record<string, unknown> = {}) => ({
  specification: spec, reason: "reviews-complete", candidate: sha,
  prerequisite_summaries: [], assignment: { id: "build", role: "Implementer", brief: "Write feature.txt" },
  unresolved_groups: [], resolutions, resolution_count: reviews.reduce((total, item) =>
    total + (item.resolved_finding_count ?? item.resolved_findings?.length ?? 0), 0),
  reviews, limits: { max_review_rounds: 6 }, round: 2,
  validation: { passed: false, outcome: "not_run", log: null },
  prior_decisions: [], operational_recovery: [],
  evidence_refs: [...reviews.map(item => item.id), ...reviews.flatMap(item => item.findings.map(item => item.id)),
    ...reviews.flatMap(item => item.full_artifact_id ? [item.full_artifact_id] : [])],
  artifact_manifest: reviews.flatMap(item => item.full_artifact_id
    ? [{ id: item.full_artifact_id, hash: item.full_artifact_hash, bytes: item.full_bytes, kind: "advisory_markdown" }] : []),
  ...extra,
});
const identity = { checkpoint_id: "11111111-1111-4111-8111-111111111111", spec_revision: 1,
  evidence_version: "b".repeat(64), candidate };

// The three-reviewer, sixteen-entry incident: six findings in one rejection and
// five in each peer rejection. Every entry keeps its original reviewer and ID,
// while prose is retrieved from the hashed artifact.
const incidentFindings = [
  Array.from({ length: 6 }, (_, index) => finding(index, "src/movement/controller.rs:612")),
  Array.from({ length: 5 }, (_, index) => finding(6 + index, "src/engine/combat.rs:358")),
  Array.from({ length: 5 }, (_, index) => finding(11 + index, "src/movement/controller.rs:612")),
];
const incidentReviews = incidentFindings.map((findings, index) =>
  compactPacketReview(review(index + 1, findings, 18), artifact(index + 1), "references"));
const incidentPacket = packet(incidentReviews,
  compactResolutionLedger(resolutionsFor(Array.from({ length: 18 }, (_, index) => `prior-finding-${index}`))));
const incidentMeasures = supervisionPacketMeasures(spec, incidentPacket, identity);
assert.ok(incidentMeasures.fits,
  `the 16-finding incident fits the complete input: ${incidentMeasures.prompt_bytes} prompt bytes + ${SUPERVISION_RETRIEVAL_RESERVE} reserve`);
assert.ok(incidentMeasures.prompt_bytes + SUPERVISION_RETRIEVAL_RESERVE <= SUPERVISION_INPUT_LIMIT,
  "one maximum retrieval and a rephrase turn still fit after the packet");
assert.equal(incidentPacket.reviews.reduce((total, item) => total + item.findings.length, 0), 16,
  "all sixteen overlapping entries remain assessable");
assert.equal(new Set(incidentPacket.reviews.flatMap(item => item.findings.map(item => item.id))).size, 16,
  "every finding keeps a distinct identity");
assert.deepEqual(incidentPacket.reviews.map(item => item.findings.length), [6, 5, 5],
  "each finding stays attributed to the reviewer that raised it");
assert.ok(incidentPacket.reviews.every(item => item.full_artifact_id && item.full_artifact_hash
  && item.full_bytes > 8192), "every review body is an immutable, hashed reference");
assert.ok(incidentPacket.reviews.every(item => item.findings.every(item =>
  item.claim && !("evidence" in item) && !("proposed_correction" in item))),
  "the packet carries claims, never shortened finding prose or corrections");
assert.equal(incidentPacket.resolutions.length, 1, "accumulated resolutions are one grouped disposition ledger");
assert.equal(incidentPacket.resolutions[0].finding_ids.length, 18, "every prior disposition keeps its finding ID");
assert.ok(incidentPacket.resolutions[0].candidate && incidentPacket.resolutions[0].evidence_ids.length,
  "the disposition ledger keeps its candidate and evidence IDs");
assert.ok(incidentPacket.artifact_manifest.every(item => item.hash && item.bytes),
  "the manifest verifies each referenced artifact by hash and size");

// The recovery specification's five-reviewer, twenty-finding case is larger than
// the incident. Tier two replaces per-review disposition references with a count;
// the grouped ledger still names every disposition.
const broadReviews = Array.from({ length: 5 }, (_, index) => compactPacketReview(
  review(index + 1, Array.from({ length: 4 }, (_, position) => finding(index * 4 + position, "src/sim/arrival.rs:214")), 20, 5),
  artifact(index + 1), "count"));
const broadPacket = packet(broadReviews,
  compactResolutionLedger(resolutionsFor(Array.from({ length: 20 }, (_, index) => `prior-finding-${index}`))));
const broadMeasures = supervisionPacketMeasures(spec, broadPacket, identity);
assert.ok(broadMeasures.fits,
  `the 20-finding case fits the complete input: ${broadMeasures.prompt_bytes} prompt bytes + ${SUPERVISION_RETRIEVAL_RESERVE} reserve`);
assert.equal(new Set(broadPacket.reviews.flatMap(item => item.findings.map(item => item.id))).size, 20,
  "all twenty findings remain assessable");
assert.equal(new Set(broadPacket.reviews.map(item => item.reviewer)).size, 5, "five reviewer identities remain distinct");
assert.ok(broadPacket.reviews.every(item => item.resolved_finding_count === 20 && !("resolved_findings" in item)),
  "review-level disposition counts point at the ledger instead of repeating twenty reasons five times");
assert.equal(broadPacket.resolutions[0].finding_ids.length, 20, "the grouped ledger retains every resolved finding");
assert.ok(broadPacket.reviews.every(item => item.full_artifact_hash === artifact(Number(item.id.slice(-1))).hash),
  "each compact review names the hash admission verified");

// Open, replacement refresh and later readiness use the same measured envelope:
// the exact checkpoint identity and candidate are in the prompt, not a guess.
for (const [reason, round, candidateRef] of [["reviews-complete", 2, candidate],
  ["before-implementation", 3, { repository_id: "repo-1", commit_id: "c".repeat(40) }],
  ["before-readiness", 2, candidate]] as const) {
  const variant = packet(incidentReviews, incidentPacket.resolutions, { reason, round, candidate: candidateRef.commit_id });
  const measured = supervisionPacketMeasures(spec, variant, { ...identity, candidate: candidateRef });
  const prompt = supervisionPrompt({ ...identity, candidate: candidateRef }, variant);
  assert.ok(measured.fits, `${reason} packet fits open and refresh limits`);
  assert.ok(prompt.includes(identity.checkpoint_id) && prompt.includes(candidateRef.commit_id),
    `${reason} prompt binds the exact checkpoint and candidate`);
  assert.match(prompt, new RegExp(`"reason":"${reason}"`), `${reason} prompt preserves its stage`);
}
for (const reviewItem of broadReviews) {
  assert.ok(reviewItem.findings.every(item => item.location && item.severity),
    "readiness claims keep severity and location after compaction");
}
const readinessReviews = Array.from({ length: 5 }, (_, index) => compactPacketReview(
  { ...review(index + 1, [], 20, 5), passed: true, summary: "Passed on the exact disputed commit" },
  artifact(index + 1), "references"));
const readinessPacket = packet(readinessReviews, broadPacket.resolutions, { reason: "before-readiness", round: 2 });
const readinessMeasures = supervisionPacketMeasures(spec, readinessPacket, identity);
assert.ok(readinessMeasures.fits, `later readiness fits with five passes: ${readinessMeasures.prompt_bytes} prompt bytes`);
assert.equal(new Set(readinessPacket.reviews.map(item => item.reviewer)).size, 5,
  "readiness keeps five distinct non-author reviewer identities");
assert.ok(readinessPacket.reviews.every(item => item.passed && item.findings.length === 0));

// A genuinely unrepresentable specification reports the stage, object, measured
// size and remedy. It never returns a shortened packet that could imply a pass.
const oversized = { ...spec, content: { ...spec.content, constraints: "x".repeat(2 * SUPERVISION_INPUT_LIMIT) } };
const hopeless = packet(incidentReviews, incidentPacket.resolutions);
const hopelessMeasures = supervisionPacketMeasures(oversized, hopeless, identity);
assert.equal(hopelessMeasures.fits, false);
const error = supervisionPacketOverflow("compacted claims and referenced evidence",
  `run 11111111-1111-4111-8111-111111111112 task task-1 round 2 candidate ${sha} reason reviews-complete`,
  oversized, hopeless, hopelessMeasures);
assert.match(error.message, /cannot be represented within the 32768-byte limit/);
assert.match(error.message, /at compacted claims and referenced evidence/);
assert.match(error.message, /run 11111111-1111-4111-8111-111111111112 task task-1 round 2/);
assert.match(error.message, /measured \d+ prompt bytes .* limit 32768/);
assert.match(error.message, /No evidence was truncated and no supervisor proposal was admitted/);
assert.match(error.message, /Safe remedy: condense the specification, reduce this round's findings, or split the task/);
assert.match(error.message, /recorded reviews, votes, resolutions and artifacts are preserved/);

// Grouping is lossless for action, candidate, finding identity and evidence IDs.
const mixed = compactResolutionLedger([
  { action_id: "action-a", candidate, finding_ids: ["f1", "f2"], evidence_ids: ["e1", "e1"] },
  { action_id: "action-a", candidate, finding_ids: ["f2", "f3"], evidence_ids: ["e2"] },
  { action_id: "action-b", candidate: { repository_id: "repo-2", commit_id: "d".repeat(40) }, finding_ids: ["f4"] },
]);
assert.equal(mixed.length, 2);
assert.deepEqual(mixed[0].finding_ids, ["f1", "f2", "f3"]);
assert.deepEqual(mixed[0].evidence_ids, ["e1", "e2"]);
assert.deepEqual(mixed[1].finding_ids, ["f4"]);

// A small review stays inline; an oversized one is referenced by artifact.
const small = { id: "review-small", round_id: "round-1", reviewer: "reviewer-1", passed: true,
  summary: "Passed", findings: [] } as ReviewInput;
assert.equal(packetReview(small, null).full_artifact_id, null);
assert.equal(compactPacketReview(review(1, [], 0), artifact(1)).full_artifact_hash, artifact(1).hash);

console.log("PASS supervision packets bound the complete input and retain assessable evidence");
