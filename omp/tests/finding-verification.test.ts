import assert from "node:assert/strict";
import { summarizeFindingVerification } from "../tesselate.ts";

const head = { repository_id: "repo", commit_id: "a".repeat(40) };
const task = { id: "task", status: "completed", owner: "coder", submitted_commits: [head] };
const finding = { id: "finding", severity: "medium", location: "x:1", evidence: "bug", proposed_correction: "fix" };
const rounds = [{ id: "old", round: 1, commit_refs: [{ ...head, commit_id: "b".repeat(40) }] }, { id: "current", round: 2, commit_refs: [head] }];
const reviews = [{ id: "original", round_id: "old", reviewer: "one", passed: false, summary: "bug", findings: [finding] },
  ...["one", "two"].map(reviewer => ({ id: `pass-${reviewer}`, event_id: `event-${reviewer}`, round_id: "current", reviewer, passed: true,
    summary: "checked", findings: [], unverified: [], resolved_findings: [{ finding_id: finding.id, reason: "verified" }] }))];
const events = [{ event_id: "event", sequence: 10, event_type: "review.findings_dispositioned", task_id: task.id,
  actor: { id: "supervisor" }, payload: { dispositions: [{ finding_id: finding.id, disposition: "fixed", reason: "inspected" }] } },
  ...["one", "two"].map((reviewer, index) => ({ event_id: `event-${reviewer}`, sequence: 11 + index,
    event_type: "review.submitted", task_id: task.id, actor: { id: reviewer },
    payload: { dispositions: [], review_id: `pass-${reviewer}`, round_id: "current", passed: true } }))];
const summarize = (t = task, r = rounds, v = reviews, e = events, required = 2) => summarizeFindingVerification(t, r, v, e, required)[0];
assert.equal(summarize().basis, "independently_reviewed");
assert.equal(summarize().recorded_by, "supervisor");
assert.equal(summarize().disposition_reason, "inspected");
for (const variants of [
  reviews.slice(0, 2),
  [reviews[0], reviews[1], { ...reviews[2], reviewer: "one" }],
  [reviews[0], reviews[1], { ...reviews[2], reviewer: "coder" }],
  [reviews[0], reviews[1], { ...reviews[2], unverified: ["not checked"] }],
  [reviews[0], reviews[1], { ...reviews[2], passed: false }],
  [reviews[0], reviews[1], { ...reviews[2], resolved_findings: [] }],
  [reviews[0], reviews[1], { ...reviews[2], round_id: "old" }],
]) assert.equal(summarize(task, rounds, variants).basis, "not_independently_verified");
assert.equal(summarize({ ...task, owner: undefined }).basis, "not_independently_verified");
assert.equal(summarize(task, [{ ...rounds[1], commit_refs: [{ ...head, repository_id: "other" }] }]).basis, "not_independently_verified");
assert.equal(summarize(task, rounds, reviews, []).disposition, null);
assert.equal(summarize(task, rounds, reviews, [...events, events[0]]).basis, "not_independently_verified");
assert.equal(summarize(task, rounds, reviews, events.map(event => event.event_id === "event" ? { ...event, sequence: 99 } : event)).basis, "not_independently_verified", "an older review cannot verify a later disposition");
assert.equal(summarize(task, rounds, reviews, events.filter(event => event.event_id !== "event-two")).basis, "not_independently_verified");
assert.equal(summarize(task, rounds, reviews, events.map(event => event.event_id === "event-two" ? { ...event, actor: { id: "other" } } : event)).basis, "not_independently_verified");
assert.equal(summarize(task, rounds, reviews, events.map(event => event.event_id === "event-two" ? { ...event, payload: { ...event.payload, review_id: "other" } } : event)).basis, "not_independently_verified");
assert.equal(summarize().task_id, task.id);
assert.equal(summarize(task, rounds, reviews, events, 3).basis, "not_independently_verified");
assert.equal(summarize(task, rounds, reviews, [{ ...events[0], payload: { dispositions: [{ ...events[0].payload.dispositions[0], disposition: "accepted" }] } }, ...events.slice(1)]).disposition, "accepted");
console.log("PASS finding verification requires exact current review evidence and an unambiguous disposition");
