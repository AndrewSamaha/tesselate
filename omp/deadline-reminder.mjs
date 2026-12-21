// Explicitly loaded OMP extension for Tesselate attempt-clock reminders.
//
// Tesselate launches stock OMP with `--no-extensions` and passes this file with
// `-e`, plus an immutable attempt budget snapshot and an attempt-scoped state
// path in the environment. The extension adds no tools and rewrites no tool
// result: it returns passive `additionalContext`, which OMP delivers outside the
// tool output before the next provider request. Discovery stays off, and this
// `.mjs` file is intentionally outside native `.ts`/`.js` auto-discovery.
//
// Without the environment variables (for example a manual `omp -e` run) it is a
// no-op, and the worker keeps the prompt and read-only snapshot from the attempt
// budget change.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import {
  initialReminderState, parseAttemptBudget, readReminderState, reminderDecision,
} from "./deadline.mjs";

function readText(path) {
  if (!path) return undefined;
  try { return readFileSync(path, "utf8"); }
  catch { return undefined; }
}

function loadState(path, budget) {
  const state = readReminderState(readText(path) ?? "");
  return state ?? initialReminderState(budget);
}

export default function deadlineReminder(pi, now = Date.now) {
  const budgetPath = process.env.TESSELATE_ATTEMPT_BUDGET;
  const statePath = process.env.TESSELATE_ATTEMPT_REMINDERS;
  const budget = parseAttemptBudget(readText(budgetPath) ?? "");
  if (!budget || !budgetPath) return;
  let state = loadState(statePath, budget);

  pi.on("tool_result", () => {
    const decision = reminderDecision(budget, state, now());
    state = decision.state;
    if (!decision.note) return;
    if (statePath) {
      try {
        const temporary = `${statePath}.${process.pid}.tmp`;
        writeFileSync(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
        renameSync(temporary, statePath);
      } catch {}
    }
    return { additionalContext: decision.note };
  });
}
