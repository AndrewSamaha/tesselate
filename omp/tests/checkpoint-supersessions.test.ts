import assert from "node:assert/strict";
import { checkpointSupersessions } from "../tesselate.ts";

const checkpoints = [
  { id: "old", status: "superseded" },
  { id: "next", status: "superseded", supersedes: "old" },
  { id: "current", status: "pending", supersedes: "next" },
];
const receipt = { event_id: "event", actor: "driver", at: "time", reason: "retry", human_source: "request", superseded_checkpoints: ["old"], replacement_checkpoints: ["next"] };
const result = checkpointSupersessions({ checkpoints, driver_repairs: [receipt] } as any);
assert.deepEqual(result[0], { checkpoint_id: "old", replacement_checkpoint_ids: ["next"], attribution: { source: "driver_repair", event_id: "event", actor: "driver", at: "time", reason: "retry", human_source: "request" } });
assert.deepEqual(result[1], { checkpoint_id: "next", replacement_checkpoint_ids: ["current"], attribution: { source: "unavailable" } });
assert.equal(checkpointSupersessions({ checkpoints, driver_repairs: [receipt, receipt] } as any)[0].attribution.source, "unavailable");
assert.equal(checkpointSupersessions({ checkpoints, driver_repairs: [{ ...receipt, actor: undefined }] } as any)[0].attribution.actor, null);
console.log("PASS checkpoint supersession attribution uses unambiguous receipts");
