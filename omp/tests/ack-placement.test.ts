import assert from "node:assert/strict";
const HASH = "5531aeb7121b80baacab9254b752e7b04b10dc64e94e0e6eeb97c026a0fe1624";
const acknowledged = (result: string) => result.includes(`TESSELATE_ACK ${HASH}`);

assert.ok(acknowledged(`TESSELATE_ACK ${HASH}\n{"passed":false}`), "standalone line");
assert.ok(acknowledged(`{"passed":false,"summary":"x","ack":"TESSELATE_ACK ${HASH}"}`), "embedded field");
assert.ok(!acknowledged(`{"passed":false,"summary":"x"}`), "absent ack must fail");
assert.ok(!acknowledged(`TESSELATE_ACK ${HASH.replace("5", "6")}`), "wrong hash must fail");
console.log("ack placement handling passed");
