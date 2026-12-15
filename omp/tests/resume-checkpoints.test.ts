import assert from "node:assert/strict";
import { selectResumeCheckpoints } from "../tesselate.ts";

const checkpoint = (id: string, extra: Record<string, unknown> = {}) => ({
  id, key: `2:${id}`, reason: "workflow-failure", spec_revision: 2, status: "applied", ...extra,
});
const select = (...checkpoints: ReturnType<typeof checkpoint>[]) => selectResumeCheckpoints({
  revisions: [{revision:2}], checkpoints,
} as Parameters<typeof selectResumeCheckpoints>[0]);
const answer = {choice:"hold"};
const held = checkpoint("held", {answer});
assert.deepEqual(select(held).reconcile.map(c => c.id), ["held"]);
assert.deepEqual(select(checkpoint("answered", {answer,status:"decided"})).reconcile.map(c => c.id), ["answered"]);
assert.deepEqual(select(checkpoint("pending", {status:"pending"})).reconcile.map(c => c.id), ["pending"]);
assert.deepEqual(select(checkpoint("running", {status:"running"})).reconcile.map(c => c.id), ["running"]);
assert.deepEqual(select(checkpoint("done")).reconcile, []);
assert.deepEqual(select(checkpoint("old", {answer,spec_revision:1}),checkpoint("superseded", {answer,status:"superseded"})).reconcile, []);
assert.deepEqual(select(checkpoint("task-answer", {answer,task_id:"task",status:"decided"})).reconcile.map(c => c.id), ["task-answer"]);
assert.deepEqual(select(checkpoint("old-task-answer", {answer,task_id:"task"})).reconcile, []);
const unanswered = checkpoint("unanswered", {status:"needs-human"});
assert.equal(select(held,unanswered).waiting?.id, "unanswered");
assert.equal(select(checkpoint("cleared", {answer:{choice:"continue"}}),unanswered).waiting?.id, "unanswered");
assert.equal(select(checkpoint("other", {status:"needs-human",task_id:"other-task"})).waiting?.id, "other");
const stopped = checkpoint("stop", {proposal:{decision:{action:"stop"}}});
assert.equal(select(stopped).stopped?.id, "stop");
assert.equal(select({...stopped,status:"decided"}).stopped?.id, "stop");
assert.equal(select({...stopped,status:"superseded"}).stopped, undefined);
assert.equal(select(checkpoint("failed", {status:"failed"})).failed?.id, "failed");
assert.equal(select(checkpoint("old-failed", {status:"failed",spec_revision:1})).failed, undefined);
assert.equal(select(held).reconcile[0].answer?.choice, "hold");
console.log("PASS resume checkpoint selection: current scope, answered global/task gates, multiple holds, failed assessments and unchanged stop decisions");
