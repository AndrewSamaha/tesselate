import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { attentionSignal, statusBlock } from "../tesselate.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "tesselate.ts"), "utf8");

// W5: "nothing is running" is not "the driver owes a decision".
assert.ok(source.includes('return "idle";'),
  "an unsupervised run with no pending decision reports idle");
assert.ok(!source.includes("idle run needs the driver"));

type Record = Parameters<typeof statusBlock>[0];
const record = (extra: Record<string, unknown> = {}) => ({
  run_id: "11111111-1111-1111-1111-111111111111", phase: "coding", workers: {},
  graph: { graph: { format: 1, nodes: [{ kind: "code", id: "build", role: "b", brief: "b" }] }, results: {} },
  ...extra,
}) as unknown as Record;

const idle = statusBlock(record(), "idle", undefined);
assert.equal(idle.blocked?.condition, null, "idle has no blocking condition");
assert.equal(idle.unblocked_by, "no one", "idle unblocks nobody");
assert.deepEqual(idle.remedies, ["resume"], "idle names its remedy");
assert.equal(attentionSignal({ run_id: "r", updated: 1, ...idle }), null, "an idle run raises no attention signal");

const running = statusBlock(record({ workers: { coder: { pid: process.pid, finished: false } } }), "running", undefined);
assert.deepEqual(running.running, ["coder"], "status names the live worker");
assert.equal(attentionSignal({ run_id: "r", updated: 1, ...running }), null, "a running run raises no attention signal");

const approval = statusBlock(record(), "needs-approval", { preview_id: "preview-1" });
assert.equal(approval.blocked?.condition, "a person must decide");
assert.equal(approval.blocked?.object, "preview-1", "the blocked object is named");
assert.equal(approval.unblocked_by, "person");
assert.ok(approval.remedies.length > 0, "the supported remedy is named");
const signal = attentionSignal({ run_id: "run-1", updated: 7, ...approval });
assert.equal(signal?.event, "attention.needs-approval");
assert.equal(signal?.object, "preview-1");
assert.equal(signal?.sequence, 7, "the signal carries a sequence a driver can resume from");

const driver = statusBlock(record(), "needs-driver", { node: "pick" });
assert.equal(driver.blocked?.object, "pick");
assert.equal(driver.unblocked_by, "driver");
assert.equal(attentionSignal({ run_id: "r", updated: 1, ...driver })?.condition, "a driver decision is pending");
console.log("PASS status and attention signal");
