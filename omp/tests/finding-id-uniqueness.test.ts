import assert from "node:assert/strict";

// Unresolved findings recur across rounds with the same ID. Accumulating them must
// keep the request list unique, or reviews.request rejects the whole round.
const accumulate = (previous: string[], current: string[]) => [...new Set([...previous, ...current])];

const round1 = ["a", "b", "c"];
const round2 = ["b", "c", "d"];
const merged = accumulate(accumulate([], round1), round2);
assert.equal(new Set(merged).size, merged.length, "accumulated ids must be unique");
assert.deepEqual(merged.sort(), ["a", "b", "c", "d"], "an unresolved id must not duplicate");
assert.deepEqual(accumulate(["a", "a"], []), ["a"], "pre-existing duplicates are collapsed");
console.log("finding id accumulation passed");
