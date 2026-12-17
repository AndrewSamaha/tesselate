import assert from "node:assert/strict";
import { reviewerReconciliation } from "../tesselate.ts";

const state = {
  revisions: [{ revision: 1 }],
  resolutions: [],
  regression_plans: [{ id: "plan", action_id: "action-1", finding_ids: ["f1"], path: ".tesselate-regressions/x.cjs", command: "node .tesselate-regressions/x.cjs", payload_hash: "h", source: {}, content: "" }],
  actions: [{ id: "action-1", task_id: "task", spec_revision: 1, decision: { decision: { action: "correct", goal: "g", required_checks: [] },
    finding_groups: [{ requirement_id: "acceptance", finding_ids: ["f1"], classification: "implementation_defect", resolution: "r", evidence_refs: [] }] } }],
} as never;
const groups = reviewerReconciliation(state, { task_id: "task" });
assert.equal(groups.length, 1);
assert.deepEqual(groups[0].finding_ids, ["f1"]);
assert.ok(!("action_id" in groups[0]), "reviewer evidence must not expose an instruction ID as if it were a finding ID");
assert.equal(groups[0].regressions.length, 1);
console.log("PASS reviewer reconciliation: only finding IDs are offered for resolution");
