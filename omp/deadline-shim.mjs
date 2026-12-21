// Freehand attempt-clock delivery.
//
// Freehand 0.1.4 runs every bash tool call as `bash -lc <command>` with
// `start_new_session=True` and merges stdout/stderr into the tool-output file it
// shows the model. Tesselate puts an attempt-local `bash` wrapper first on PATH;
// the wrapper resolves the real bash and execs this module, which:
//
// 1. spawns the real bash with the exact arguments and the caller's working
//    directory, stdio and environment,
// 2. writes one labeled note to stderr only after a normal command completion,
//    never inside a pipeline, redirection, command substitution or the JSONL
//    result stream, and
// 3. exits with the command's status or re-raises its signal.
//
// Nested shells never reach this path: the wrapper removes its own directory
// from PATH before exec, so only the outer `bash -lc` invocation is wrapped.
import { spawn } from "node:child_process";
import { readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import {
  initialReminderState, parseAttemptBudget, readReminderState, reminderDecision,
} from "./deadline.mjs";

const [realBash, ...args] = process.argv.slice(2);
if (!realBash) {
  writeSync(2, "tesselate deadline wrapper: missing real bash\n");
  process.exit(127);
}

const budgetPath = process.env.TESSELATE_ATTEMPT_BUDGET;
const statePath = process.env.TESSELATE_ATTEMPT_REMINDERS;
const env = { ...process.env };
for (const name of [
  "TESSELATE_ATTEMPT_BUDGET", "TESSELATE_ATTEMPT_REMINDERS",
  "TESSELATE_DEADLINE_SHIM", "TESSELATE_DEADLINE_RUNTIME",
]) delete env[name];

function readText(path) {
  if (!path) return "";
  try { return readFileSync(path, "utf8"); } catch { return ""; }
}

let budget;
try { budget = parseAttemptBudget(readText(budgetPath)); } catch {}

function deliver() {
  if (!budget) return;
  try {
    const previous = readReminderState(readText(statePath));
    const decision = reminderDecision(budget,
      previous && previous.attempt_id === budget.attempt_id ? previous : initialReminderState(budget), Date.now());
    if (statePath && decision.state) {
      try {
        const temporary = `${statePath}.${process.pid}.tmp`;
        writeFileSync(temporary, `${JSON.stringify(decision.state)}\n`, { mode: 0o600 });
        renameSync(temporary, statePath);
      } catch {}
    }
    if (decision.note) writeSync(2, `\n${decision.note}\n`);
  } catch {
    // A reminder never changes the command's result or blocks its output.
  }
}

const child = spawn(realBash, args, { stdio: "inherit", env });
child.on("error", error => {
  // Match a shell that could not start its command: report it and use 127.
  writeSync(2, `tesselate deadline wrapper: ${error.message}\n`);
  process.exit(127);
});
child.on("close", (code, signal) => {
  if (signal) {
    // Preserve the command's terminal signal for Freehand and its runner.
    try { process.kill(process.pid, signal); } catch { process.exit(128); }
    return;
  }
  // No note for an interrupted or killed command: there is no next model turn.
  deliver();
  process.exit(code ?? 1);
});
