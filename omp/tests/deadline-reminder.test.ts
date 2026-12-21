import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FINAL_REPORT_FRACTION, MIN_NOTE_GAP_MS, REMINDER_BANDS, humanDuration, initialReminderState,
  parseAttemptBudget, readReminderState, reminderBand, reminderClock, reminderDecision, reminderNote,
} from "../deadline.mjs";
import deadlineReminder from "../deadline-reminder.mjs";

const started = Date.parse("2026-12-21T12:00:00.000Z");
const budget = (overrides: Record<string, unknown> = {}) => ({
  version: 1, attempt_id: "attempt-reviewer-1", label: "reviewer-0-round-1", role: "reviewer",
  started_at: new Date(started).toISOString(), deadline_at: new Date(started + 1_200_000).toISOString(),
  limit_seconds: 1_200, limit_kind: "role", limit_source: "max_review_seconds",
  role_limit_seconds: 1_200, role_limit_source: "max_review_seconds",
  remaining_seconds_at_dispatch: 1_200, ...overrides,
});
const at = (seconds: number) => started + seconds * 1000;

// Bands use the actual capped attempt window, not the uncapped role default.
assert.deepEqual(REMINDER_BANDS.map(band => [band.id, band.minFraction, band.intervalSeconds]),
  [["over-half", 0.5, 300], ["quarter", 0.25, 120], ["tenth", 0.1, 60], ["final", 0, 0]]);
assert.equal(reminderBand(1_200, 1_200).id, "over-half");
assert.equal(reminderBand(600, 1_200).id, "quarter", "exactly 50% is already the 25-50% band");
assert.equal(reminderBand(300, 1_200).id, "tenth", "exactly 25% is already the 10-25% band");
assert.equal(reminderBand(120, 1_200).id, "final", "exactly 10% is the final band");
assert.equal(reminderBand(0, 1_200), undefined);
assert.equal(reminderBand(60, 0), undefined);
assert.equal(humanDuration(1_200), "20m");
assert.equal(humanDuration(605), "10m 5s");
assert.equal(humanDuration(42), "42s");

const clock = reminderClock(budget(), at(300));
assert.deepEqual({ remaining: clock.remainingSeconds, limit: clock.limitSeconds, band: clock.band.id, final: clock.finalReport },
  { remaining: 900, limit: 1_200, band: "over-half", final: false });
assert.ok(clock.remainingSeconds <= clock.limitSeconds, "never advertise more than the attempt window");
assert.deepEqual(reminderClock(budget(), at(1_200)), { remainingSeconds: 0, limitSeconds: 1_200, expired: true });
assert.equal(reminderClock(budget({ deadline_at: "not a date" }), at(0)), undefined);
assert.equal(reminderClock(budget({ limit_seconds: 0 }), at(0)), undefined);

// The dispatch prompt is the first disclosure. A tool result right after it
// repeats nothing, and the five-minute cadence counts from attempt start.
let state = initialReminderState(budget(), at(5));
assert.equal(reminderDecision(budget(), state, at(5)).note, undefined);
assert.equal(reminderDecision(budget(), state, at(299)).note, undefined);
let decision = reminderDecision(budget(), state, at(300));
assert.ok(decision.note);
assert.equal(decision.state.band, 0);
assert.match(decision.note, /15m remaining of 20m/);
assert.match(decision.note, /reviewer/);
assert.match(decision.note, /return the findings you have and name every item you could not verify/);
assert.doesNotMatch(decision.note, /retry|reset|skip|passed/i);
state = decision.state;
assert.equal(reminderDecision(budget(), state, at(500)).note, undefined, "no note before the 5-minute interval");
assert.ok(reminderDecision(budget(), state, at(600)).note);

// Crossing into a lower band is immediate, then obeys the two-minute cadence.
decision = reminderDecision(budget(), state, at(600));
state = decision.state;
decision = reminderDecision(budget(), state, at(720));
assert.ok(decision.note, "a band crossing is delivered even before the previous band's interval");
assert.equal(decision.state.band, 1);
assert.match(decision.note, /8m remaining/);
state = decision.state;
assert.equal(reminderDecision(budget(), state, at(839)).note, undefined);
decision = reminderDecision(budget(), state, at(840));
assert.ok(decision.note, "the quarter band repeats every two minutes");
state = decision.state;

// A command spanning many bands produces one note for the most urgent band.
let missed = initialReminderState(budget(), at(0));
let jumped = reminderDecision(budget(), missed, at(1_140));
assert.ok(jumped.note, "a missed crossing is still delivered");
assert.equal(jumped.state.band, 3);
assert.equal(jumped.state.count, 1, "one coalesced note, not one per missed band");
assert.match(jumped.note, /FINAL REPORT WINDOW/);
assert.match(jumped.note, /1m|60s/);

// The final 10% is every eligible boundary, deduplicated within a second and
// stable enough for a parallel OMP batch to collapse to one delivery.
const finalBudget = budget();
const finalState = { ...jumped.state, last_at: at(1_140) };
assert.equal(reminderDecision(finalBudget, finalState, at(1_140) + MIN_NOTE_GAP_MS - 1).note, undefined);
const firstFinal = reminderDecision(finalBudget, finalState, at(1_141));
assert.ok(firstFinal.note);
const parallel = reminderDecision(finalBudget, finalState, at(1_142));
assert.ok(parallel.note);
assert.equal(parallel.note, firstFinal.note, "parallel results in one batch carry identical text");
const nextTurn = reminderDecision(finalBudget, firstFinal.state, at(1_143));
assert.ok(nextTurn.note);

// Short attempts alert on crossings instead of waiting for a cadence that
// outlives them. The window here is the real 30-second allowance.
const short = budget({ attempt_id: "attempt-short", role: "coder", limit_seconds: 30,
  deadline_at: new Date(started + 30_000).toISOString() });
const shortState = initialReminderState(short, at(0));
assert.equal(shortState.band, 0);
assert.equal(reminderDecision(short, shortState, at(10)).note, undefined);
const shortCrossing = reminderDecision(short, shortState, at(16));
assert.ok(shortCrossing.note, "crossing 50% in a 30-second attempt is delivered at once");
assert.equal(shortCrossing.state.band, 1);
assert.ok(Date.parse(shortCrossing.note.match(/hard cutoff (.*); role/)![1]) === started + 30_000);
assert.equal(reminderDecision(short, shortCrossing.state, at(30)).note, undefined, "the runner owns an expired cutoff");

// Role-specific guidance, and no authority the reminder does not have.
const roleNote = (role: string) => reminderNote({ ...budget(), role }, reminderClock(budget(), at(300)));
assert.match(roleNote("coder"), /preserve partial work/);
assert.match(roleNote("coder"), /An unrun check is not a pass/);
assert.match(roleNote("comparison reviewer"), /incomplete review is not a pass/);
assert.match(roleNote("supervisor"), /unresolved decisions/);
assert.match(roleNote("planner"), /unresolved decisions/);
for (const role of ["coder", "reviewer", "supervisor", "advisory"]) {
  const note = roleNote(role);
  assert.doesNotMatch(note, /you (may|should) retry|retry authorized|budget (was|is) reset|accept(ed)? late|skip the check/i);
  assert.match(note, /Only the runner enforces this cutoff/);
}

// The snapshot is immutable and malformed or missing input degrades to no
// delivery instead of blocking the launch.
assert.ok(parseAttemptBudget(JSON.stringify({ ...budget(), immutable: true })));
for (const raw of ["", "{}", "{not json", JSON.stringify({ ...budget(), version: 2 }), JSON.stringify({ ...budget(), limit_seconds: 0 })]) {
  assert.equal(parseAttemptBudget(raw), undefined);
}
assert.equal(readReminderState(""), undefined);
assert.equal(readReminderState("{not json"), undefined);
assert.equal(readReminderState(JSON.stringify({ ...state, band: "final" })), undefined);
assert.ok(readReminderState(JSON.stringify(state)));

// A retried label is a new attempt: it gets a new window and cannot inherit the
// previous attempt's band or cadence.
const stale = { ...jumped.state, count: 9 };
const retryBudget = { ...budget(), attempt_id: "attempt-reviewer-2", started_at: new Date(at(1_200)).toISOString(),
  deadline_at: new Date(at(2_400)).toISOString() };
const retryStart = initialReminderState(retryBudget, at(1_205));
assert.equal(retryStart.band, 0);
assert.equal(retryStart.count, 0);
const retryDecision = reminderDecision(retryBudget, stale, at(1_205));
assert.equal(retryDecision.note, undefined, "the old attempt's pending cadence does not fire on the retry");
assert.equal(retryDecision.state.attempt_id, "attempt-reviewer-2");

// The OMP extension is an explicit, no-tool extension: it returns passive
// additionalContext only, persists its cadence and is inert without the
// attempt environment.
const root = mkdtempSync(join(tmpdir(), "tesselate-deadline-extension-"));
const original = { ...process.env };
try {
  const budgetPath = join(root, "attempt.budget.json");
  const statePath = join(root, "attempt.reminders.json");
  // The extension takes an optional clock so delivery and reload assertions do
  // not depend on wall-clock progress between writing the snapshot and the
  // tool-result boundary. Production still defaults to Date.now.
  const now = started;
  const clock = () => now;
  writeFileSync(budgetPath, JSON.stringify({ ...budget(), attempt_id: "attempt-omp",
    started_at: new Date(now - 99_000).toISOString(), deadline_at: new Date(now + 1_000).toISOString(),
    limit_seconds: 100, immutable: true }));
  let handler: (() => unknown) | undefined;
  const pi = { on: (event: string, fn: () => unknown) => { assert.equal(event, "tool_result"); handler = fn; } };
  process.env.TESSELATE_ATTEMPT_BUDGET = budgetPath;
  process.env.TESSELATE_ATTEMPT_REMINDERS = statePath;
  deadlineReminder(pi as never, clock);
  assert.ok(handler, "the extension listens at the tool-result boundary");
  const result = handler!() as { additionalContext?: string; content?: unknown };
  assert.ok(result?.additionalContext, "the next request receives a reminder outside the tool result");
  assert.equal(result.content, undefined, "the tool result is not rewritten");
  assert.match(result.additionalContext!, /FINAL REPORT WINDOW/);
  assert.match(readFileSync(statePath, "utf8"), /attempt-omp/);

  // An extension reload reads the persisted cadence; it cannot replay the note
  // or reset the clock.
  handler = undefined;
  const reloaded = { on: (_event: string, fn: () => unknown) => { handler = fn; } };
  deadlineReminder(reloaded as never, clock);
  assert.equal(handler!(), undefined, "a reloaded extension does not replay the same note");

  handler = undefined;
  delete process.env.TESSELATE_ATTEMPT_BUDGET;
  const inert = { on: (_event: string, fn: () => unknown) => { handler = fn; } };
  deadlineReminder(inert as never, clock);
  assert.equal(handler, undefined, "no budget means no extension behavior, only the prompt fallback");
} finally {
  process.env = original;
  rmSync(root, { recursive: true, force: true });
}

assert.ok(FINAL_REPORT_FRACTION === 0.05);
console.log("PASS deadline reminders: bands, crossings, cadence, coalescing, parallel dedupe, roles, retry, extension delivery");
