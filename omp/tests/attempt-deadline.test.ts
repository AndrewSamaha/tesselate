import assert from "node:assert/strict";
import { attemptDeadline } from "../tesselate.ts";

const startedAt = "2026-12-15T17:25:00.000Z";
const started = Date.parse(startedAt);
const originalNow = Date.now;
try {
  for (const setupDelay of [0, 1, 75, 3_500, 7_200_001]) {
    Date.now = () => started + setupDelay;
    for (const seconds of [20, 120, 1_200, 7_200]) {
      const deadline = attemptDeadline(startedAt, seconds);
      assert.equal(Date.parse(deadline) - started, seconds * 1000);
      assert.equal(deadline, new Date(started + seconds * 1000).toISOString());
    }
    assert.equal(attemptDeadline(startedAt, 7_200, started + 5_000), new Date(started + 5_000).toISOString());
    assert.equal(attemptDeadline(startedAt, 7_200, Infinity, started + 3_000), new Date(started + 3_000).toISOString());
    assert.equal(attemptDeadline(startedAt, 7_200, started + 5_000, started + 3_000), new Date(started + 3_000).toISOString());
    assert.equal(attemptDeadline(startedAt, 7_200, started + 2_000, started + 3_000), new Date(started + 2_000).toISOString());
  }
  Date.now = () => started + 7_200_001;
  assert.ok(Date.parse(attemptDeadline(startedAt, 7_200)) < Date.now());
  assert.ok(Date.parse(attemptDeadline(startedAt, 20, started - 1)) < started);
  assert.throws(() => attemptDeadline("invalid", 7_200), RangeError);
} finally {
  Date.now = originalNow;
}
console.log("PASS attempt deadlines: setup delay, exact two-hour boundary, shorter budgets, run/checkpoint caps and no clock renewal");
