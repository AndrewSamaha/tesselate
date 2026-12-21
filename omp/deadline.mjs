// Shared attempt-clock reminder policy for stock OMP and Freehand workers.
//
// One derivation, two delivery paths:
// - OMP loads `deadline-reminder.mjs` explicitly (`-e` while discovery stays off)
//   and returns `tool_result.additionalContext` for the next provider request.
// - Freehand gets an attempt-local `bash` wrapper on PATH; it runs the real
//   `bash -lc` unchanged and writes one labeled note to stderr after the
//   command finishes, which Freehand merges into the tool result the model sees.
//
// The attempt budget snapshot written before launch is immutable: a restart,
// retry, extension or policy change never rewrites it or resets this cadence.
// Reminders are advisory. They never pass a check, waive a finding, extend a
// cutoff, restart a process or accept late output.

export const REMINDER_VERSION = 1;
export const FINAL_REPORT_FRACTION = 0.05;
// Parallel tool results in one OMP batch share identical text and collapse to
// one delivery. Sequential results still cannot produce more than one note per
// second, so a burst of tiny commands cannot pile up countdowns.
export const MIN_NOTE_GAP_MS = 1_000;

// `minFraction` is the fraction of the attempt allowance still remaining when
// the band begins. `intervalSeconds` is the cadence inside that band; 0 means
// every eligible feedback boundary.
export const REMINDER_BANDS = Object.freeze([
  Object.freeze({ id: "over-half", minFraction: 0.5, intervalSeconds: 300 }),
  Object.freeze({ id: "quarter", minFraction: 0.25, intervalSeconds: 120 }),
  Object.freeze({ id: "tenth", minFraction: 0.1, intervalSeconds: 60 }),
  Object.freeze({ id: "final", minFraction: 0, intervalSeconds: 0 }),
]);

const ROLES = Object.freeze({
  coder: "Coders: preserve partial work (commit or save it), report only the checks you actually ran, and name every required check you could not finish. An unrun check is not a pass.",
  reviewer: "Reviewers: return the findings you have and name every item you could not verify. An incomplete review is not a pass.",
  supervisor: "Supervisors: report unresolved decisions and the evidence still missing. Do not present an open question as settled.",
});

function normalizedRole(role) {
  const text = String(role ?? "").toLowerCase();
  if (text.includes("review")) return "reviewer";
  if (text.includes("coder") || text.includes("implement")) return "coder";
  if (text.includes("supervisor") || text.includes("planner") || text.includes("decision") || text.includes("design")) return "supervisor";
  return "worker";
}

export function humanDuration(seconds) {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes < 60) return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

// The band is the most urgent reminder that applies now. A command that spans
// several bands therefore produces one note for the newest band, not one per
// missed band.
export function reminderBand(remainingSeconds, limitSeconds) {
  if (!(remainingSeconds > 0) || !(limitSeconds > 0)) return undefined;
  const fraction = remainingSeconds / limitSeconds;
  for (let index = 0; index < REMINDER_BANDS.length; index++) {
    if (fraction > REMINDER_BANDS[index].minFraction) return { index, ...REMINDER_BANDS[index] };
  }
  return { index: REMINDER_BANDS.length - 1, ...REMINDER_BANDS[REMINDER_BANDS.length - 1] };
}

export function reminderClock(budget, now = Date.now()) {
  const deadlineMs = Date.parse(budget?.deadline_at ?? "");
  const limitSeconds = Number(budget?.limit_seconds);
  if (!Number.isFinite(deadlineMs) || !(limitSeconds > 0)) return undefined;
  const remainingMs = deadlineMs - now;
  if (!(remainingMs > 0)) return { remainingSeconds: 0, limitSeconds, expired: true };
  // Never advertise more usable time than the attempt allowance or the hard
  // deadline, whichever is smaller.
  const remainingSeconds = Math.min(limitSeconds, Math.floor(remainingMs / 1000));
  const band = reminderBand(remainingSeconds, limitSeconds);
  if (!band) return undefined;
  return { remainingSeconds, limitSeconds, band, finalReport: remainingSeconds / limitSeconds <= FINAL_REPORT_FRACTION };
}

// Start at the band that already applies, with the cadence anchored to the
// attempt start. The dispatch prompt carries the first disclosure; a note is
// not repeated just because the first tool result arrived. A crossing into a
// more urgent band is still delivered at the next eligible boundary, which is
// what gives short attempts their warning.
export function initialReminderState(budget, now = Date.now()) {
  const clock = reminderClock(budget, now);
  const state = { version: REMINDER_VERSION, attempt_id: String(budget?.attempt_id ?? "unknown"),
    band: clock?.band?.index ?? -1, count: 0, last_at: Date.parse(budget?.started_at ?? "") || 0,
    final_report: Boolean(clock?.finalReport) };
  return state;
}

// Decide whether the feedback boundary that just happened should carry a note.
// State is attempt-scoped and persisted, so reloading the extension or
// restarting a wrapper cannot replay an older cadence.
export function reminderDecision(budget, state, now = Date.now()) {
  const clock = reminderClock(budget, now);
  if (!clock || clock.expired) return { state, note: undefined, clock };
  const attemptId = String(budget?.attempt_id ?? "unknown");
  const previous = state && state.version === REMINDER_VERSION && state.attempt_id === attemptId
    ? state : initialReminderState(budget, now);
  const bandIndex = clock.band.index;
  // A more urgent band is always a crossing, even when the attempt is short and
  // started inside it; that is what makes a 20-second attempt get its warning.
  const crossed = bandIndex > previous.band;
  // The first boundary inside the final band is delivered even when the
  // attempt is only seconds old; a short attempt must not lose its warning to
  // the anti-burst gap.
  const insideCadence = bandIndex === previous.band
    && (clock.band.intervalSeconds === 0
      ? previous.count === 0 || now - previous.last_at >= MIN_NOTE_GAP_MS
      : now - previous.last_at >= clock.band.intervalSeconds * 1000);
  if (!crossed && !insideCadence) return { state: previous, note: undefined, clock };
  const next = {
    version: REMINDER_VERSION,
    attempt_id: attemptId,
    band: bandIndex,
    count: previous.count + 1,
    last_at: now,
    final_report: previous.final_report || clock.finalReport,
  };
  return { state: next, note: reminderNote(budget, clock), clock };
}

export function reminderNote(budget, clock) {
  const role = normalizedRole(budget?.role);
  // The final band can fire on every tool result; a coarse downward bucket
  // keeps a parallel batch byte-identical for the host to collapse, and never
  // advertises more time than actually remains.
  const shown = clock.band.id === "final"
    ? clock.remainingSeconds < 5 ? "under 5s" : humanDuration(Math.floor(clock.remainingSeconds / 5) * 5)
    : humanDuration(clock.remainingSeconds);
  const header = `[Tesselate attempt clock] ${shown} remaining of ${humanDuration(clock.limitSeconds)}; hard cutoff ${budget.deadline_at}; role ${role}.`;
  const urgency = clock.finalReport
    ? "FINAL REPORT WINDOW: stop starting new work and return an honest final result now."
    : clock.band.id === "final"
      ? "Return your final result at the next opportunity; do not start new work."
      : clock.band.id === "tenth"
        ? "Wrap up now: finish the current check and prepare your result."
        : clock.band.id === "quarter"
          ? "Begin converging: finish work in progress before starting anything new."
          : "No change needed; keep the plan within the remaining time.";
  return [
    header,
    urgency,
    ROLES[role] ?? ROLES.supervisor,
    "Only the runner enforces this cutoff. A budget or policy change applies to a later invocation; earlier clock notes are superseded and this attempt is not extended. Unfinished or unverified work stays that way.",
  ].join("\n");
}

// Budget snapshots are written before spawn and never rewritten. A malformed or
// missing snapshot degrades to the prompt-only disclosure from the attempt
// budget work; it never blocks the launch.
export function parseAttemptBudget(raw) {
  let value;
  try { value = typeof raw === "string" ? JSON.parse(raw) : raw; }
  catch { return undefined; }
  if (!value || typeof value !== "object" || value.version !== REMINDER_VERSION) return undefined;
  if (typeof value.role !== "string" || typeof value.deadline_at !== "string") return undefined;
  if (!Number.isFinite(Date.parse(value.deadline_at))) return undefined;
  if (!(Number(value.limit_seconds) > 0)) return undefined;
  return value;
}

export function readReminderState(raw) {
  try {
    const value = JSON.parse(raw);
    if (value && value.version === REMINDER_VERSION && typeof value.attempt_id === "string"
      && Number.isInteger(value.band) && Number.isFinite(value.last_at)) return value;
  } catch {}
  return undefined;
}
