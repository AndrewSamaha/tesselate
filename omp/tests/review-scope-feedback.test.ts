import assert from "node:assert/strict";

// Mirrors reviewScopeErrors: ineligible IDs are named, and a one-character typo
// points at the intended ID so the reviewer can correct it.
const near = (id: string, allowed: string[]) => allowed
  .map(candidate => ({ candidate, distance: id.length === candidate.length
    ? [...id].filter((char, index) => char !== candidate[index]).length
    : Number.MAX_SAFE_INTEGER }))
  .sort((l, r) => l.distance - r.distance)[0];

const eligible = ["c6c7f6a8-6d3c-44d4-9a84-c6cb03b7e1b9", "f48ce050-be30-40bc-b18a-52d04fa278fb"];

const typo = near("c6c7f8a8-6d3c-44d4-9a84-c6cb03b7e1b9", eligible);
assert.equal(typo.candidate, eligible[0], "a one-character typo must name the intended ID");
assert.equal(typo.distance, 1, "distance must be one character");

const exact = near(eligible[1], eligible);
assert.equal(exact.distance, 0, "an eligible ID matches exactly");

const unrelated = near("00000000-0000-0000-0000-000000000000", eligible);
assert.ok(unrelated.distance > 2, "an unrelated ID must not claim a near match");
console.log("review scope feedback passed");
