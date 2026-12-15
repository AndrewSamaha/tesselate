import assert from "node:assert/strict";
import { supervisorLookupReply, supervisorRetrievalContext, supervisorRetrievalPrompt } from "../tesselate.ts";

const artifact = "11111111-1111-4111-8111-111111111111";
const request = { artifact_id: artifact, offset: 0, length: 8192 };
assert.ok(supervisorLookupReply({ retrieval_request: request }));
assert.ok(supervisorLookupReply({ retrieval_request: request, carry_forward: "Earlier facts remain untrusted evidence." }));
for (const reply of [null, [], { retrieval_request: null }, { retrieval_request: { ...request, offset: -1 } },
  { retrieval_request: { ...request, offset: 0x100000000 } }, { retrieval_request: { ...request, length: 8193 } },
  { retrieval_request: { ...request, artifact_id: "../../secret" } }, { retrieval_request: { ...request, extra: true } },
  { retrieval_request: request, carry_forward: "x".repeat(4001) }, { retrieval_request: request, carry_forward: "bad\0notes" },
  { retrieval_request: request, scope: "expanded" }]) assert.ok(!supervisorLookupReply(reply), JSON.stringify(reply));

const reads = [
  { id: "r1", checkpoint_id: "checkpoint", artifact_id: artifact, offset: 0, length: 8192, excerpt: "earlier evidence" },
  { id: "r2", checkpoint_id: "checkpoint", artifact_id: artifact, offset: 8192, length: 8192, excerpt: "later evidence" },
  { id: "r3", checkpoint_id: "other", artifact_id: artifact, offset: 16384, length: 8192, excerpt: "unrelated evidence" },
];
const context = supervisorRetrievalContext("checkpoint", "version", reads);
assert.equal(context.coverage.length, 2);
assert.deepEqual(context.excerpts.map(r => r.excerpt), ["earlier evidence", "later evidence"]);
const compact = supervisorRetrievalContext("checkpoint", "version", reads,
  { evidence_version: "version", through: 1, notes: "Earlier evidence: artifact range 0-8192." });
assert.equal(compact.coverage.length, 2);
assert.equal(compact.excerpts.length, 1);
assert.equal(compact.excerpts[0].excerpt, "later evidence");
assert.match(compact.carry_forward!.notes, /Earlier evidence/);
for (const carry of [
  { evidence_version: "stale", through: 1, notes: "stale" },
  { evidence_version: "version", through: 3, notes: "unseen" },
  { evidence_version: "version", through: -1, notes: "invalid" },
]) assert.throws(() => supervisorRetrievalContext("checkpoint", "version", reads, carry), /does not match/);
assert.throws(() => supervisorRetrievalContext("checkpoint", "version", [...reads,
  { ...reads[0], error: "retrieval time exhausted" }]), /prior retrieval was denied/);
assert.throws(() => supervisorRetrievalPrompt("x".repeat(32768), "checkpoint", "version", reads), /packet exhausted/);
const prompt = supervisorRetrievalPrompt("Immutable spec.", "checkpoint", "version", reads);
assert.match(prompt, /earlier evidence/);
assert.match(prompt, /later evidence/);
assert.ok(!prompt.includes("unrelated evidence"));
console.log("PASS supervisor handoff protocol, cumulative evidence, scope binding, compaction, and bounds");
