import assert from "node:assert/strict";
import { unresolvedCorrections } from "../tesselate.ts";

const action = (id: string, findings: string[]) => ({
  id, task_id: "task", spec_revision: 1, decision: { decision: { action: "correct", goal: "x", required_checks: [] },
    finding_groups: [{ requirement_id: "acceptance", finding_ids: findings, classification: "implementation_defect",
      resolution: "fix it", evidence_refs: [] }] },
});
const state = { revisions: [{ revision: 1 }], resolutions: [], actions: [action("a1", ["f1"]), action("a2", ["f2"])] } as never;

assert.equal(unresolvedCorrections(state, { task_id: "task" }).length, 2, "both unreconciled groups remain open");
const latest = unresolvedCorrections(state, { task_id: "task", resolved_finding_ids: ["f1"] });
assert.deepEqual(latest.map(({ action }) => action.id), ["a2"], "only an explicitly reconciled finding is closed");
const partial = unresolvedCorrections({ ...state, actions: [action("a3", ["f1", "f2"])] } as never,
  { task_id: "task", resolved_finding_ids: ["f1"] });
assert.equal(partial.length, 1, "partial reconciliation cannot silently drop an open finding");
assert.equal(unresolvedCorrections({ ...state, reviews: [] } as never, { task_id: "other", resolved_finding_ids: ["f2"] }).length, 0,
  "other tasks never inherit this task's groups");
console.log("PASS correction scope: reconciliation closes only explicitly fixed findings and keeps partial groups open");
