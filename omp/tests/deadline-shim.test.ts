import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { freehandClockWrapper, prepareAttemptReminders } from "../tesselate.ts";

const here = dirname(fileURLToPath(import.meta.url));
const shimModule = join(here, "..", "deadline-shim.mjs");
const runtime = process.execPath;
const root = mkdtempSync(join(tmpdir(), "tesselate-deadline-shim-"));
const started = Date.now() - 600_000;
const budgetPath = join(root, "attempt.budget.json");
const statePath = join(root, "attempt.reminders.json");
const shimDir = join(root, "path");
const cwd = join(root, "work");
let budget = {
  version: 1, attempt_id: "attempt-freehand-1", role: "coder",
  started_at: new Date(started).toISOString(),
  deadline_at: new Date(started + 1_200_000).toISOString(),
  limit_seconds: 1_200, limit_kind: "role", limit_source: "max_worker_seconds",
  role_limit_seconds: 1_200, role_limit_source: "max_worker_seconds",
  remaining_seconds_at_dispatch: 600, immutable: true,
};
const writeBudget = (value: Record<string, unknown>) => { budget = { ...budget, ...value }; writeFileSync(budgetPath, JSON.stringify(budget)); };

function install() {
  rmSync(shimDir, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
  mkdirSync(shimDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const bash = ["/bin/bash", "/usr/bin/bash"].find(path => { try { readFileSync(path); return true; } catch { return false; } }) ?? "/bin/bash";
  writeFileSync(join(shimDir, "bash"), freehandClockWrapper(bash), { mode: 0o700 });
  chmodSync(join(shimDir, "bash"), 0o700);
}

function run(command: string, options: { env?: Record<string, string>; clean?: boolean } = {}) {
  const env = options.clean ? { ...process.env } : {
    ...process.env,
    PATH: `${shimDir}:${process.env.PATH}`,
    TESSELATE_ATTEMPT_BUDGET: budgetPath,
    TESSELATE_ATTEMPT_REMINDERS: statePath,
    TESSELATE_DEADLINE_RUNTIME: runtime,
    TESSELATE_DEADLINE_SHIM: shimModule,
    ...options.env,
  } as NodeJS.ProcessEnv;
  return spawnSync(join(shimDir, "bash"), ["-lc", command], { cwd, env, encoding: "utf8" });
}
const noteLine = (text: string) => text.includes("[Tesselate attempt clock]");
const split = (text: string) => {
  const index = text.indexOf("\n[Tesselate attempt clock]");
  return index < 0 ? [text, ""] : [text.slice(0, index + 1), text.slice(index + 1)];
};

try {
  install();
  writeBudget({});
  const budgetHash = createHash("sha256").update(readFileSync(budgetPath)).digest("hex");

  // Success: the command output is untouched; one labeled note follows it on
  // stderr, which Freehand merges into the tool result the model sees.
  let result = run("printf 'hello\\n'");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "hello\n", "stdout belongs to the command");
  assert.ok(noteLine(result.stderr), "the model-visible tool result carries the note");
  const [before, note] = split(result.stderr);
  assert.equal(before, "\n");
  assert.match(note, /(9m 59s|10m) remaining of 20m/);
  assert.match(note, /role coder/);
  assert.doesNotMatch(result.stdout, /Tesselate attempt clock/, "never injected into command stdout");
  assert.equal(createHash("sha256").update(readFileSync(budgetPath)).digest("hex"), budgetHash, "the snapshot is immutable");

  // Failure keeps the exit status and still gives the model a note after the
  // command, not instead of its output.
  rmSync(statePath, { force: true });
  result = run("printf 'partial'; exit 7");
  assert.equal(result.status, 7);
  assert.equal(split(result.stderr)[0], "\n");
  assert.ok(noteLine(result.stderr));

  // Quoting, pipelines and command substitution are the shell's, unchanged.
  rmSync(statePath, { force: true });
  result = run(`printf '%s\\n' "a b" 'c$d'; printf 'x\\ny\\n' | grep y; v=$(printf 'captured'); printf '[%s]' "$v"`);
  assert.equal(result.stdout, "a b\nc$d\ny\n[captured]");
  assert.ok(noteLine(result.stderr));

  // Redirection must not receive the note.
  rmSync(statePath, { force: true });
  result = run("printf 'data\\n' > redirected.txt");
  assert.equal(readFileSync(join(cwd, "redirected.txt"), "utf8"), "data\n");
  assert.equal(result.stdout, "");
  assert.ok(noteLine(result.stderr));

  // Nested shells never reach the wrapper: no recursion, no extra notes, and
  // none of the attempt variables leak into the command's environment.
  rmSync(statePath, { force: true });
  result = run("bash -c 'printf nested'; env | grep -E '^TESSELATE_(ATTEMPT|DEADLINE)_' || true");
  assert.equal(result.stdout, "nested");
  assert.equal((result.stderr.match(/\[Tesselate attempt clock\]/g) ?? []).length, 1, "exactly one note from the outer invocation");
  assert.equal(result.stdout.includes("TESSELATE_ATTEMPT"), false, "attempt variables do not leak into the command");

  // Large output survives intact, with the note after it.
  rmSync(statePath, { force: true });
  result = run("head -c 200000 /dev/zero | tr '\\0' 'x'");
  assert.equal(result.stdout.length, 200_000);
  assert.match(result.stdout, /^x+$/, "large output is not truncated or rewritten");
  assert.ok(noteLine(result.stderr));

  // A signaled command is reported as a signal, not as a made-up exit code,
  // and gets no note because no next model turn follows.
  rmSync(statePath, { force: true });
  result = run("kill -TERM $$");
  assert.equal(result.signal, "SIGTERM");
  assert.equal(noteLine(result.stderr), false);

  // A command that outlives the cutoff gets no note: late output is not
  // accepted, and the runner owns termination.
  rmSync(statePath, { force: true });
  writeBudget({ started_at: new Date(Date.now() - 200_000).toISOString(), deadline_at: new Date(Date.now() - 1_000).toISOString(), limit_seconds: 199 });
  result = run("printf 'late'");
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "late");
  assert.equal(noteLine(result.stderr), false);
  writeBudget({ started_at: new Date(started).toISOString(), deadline_at: new Date(started + 1_200_000).toISOString(), limit_seconds: 1_200 });

  // Missing delivery assets never break the command: the wrapper falls back to
  // the real bash with the same output and status.
  result = run("printf 'still works'", { env: { TESSELATE_DEADLINE_SHIM: join(root, "absent.mjs") } });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "still works");
  assert.equal(noteLine(result.stderr), false);

  // No attempt budget means no note at all; the prompt and snapshot remain the
  // only disclosure, and the command is unaffected.
  rmSync(statePath, { force: true });
  result = run("printf 'plain'", { clean: true });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "plain");
  assert.equal(noteLine(result.stderr), false);

  // The launcher wires exactly this: explicit extension for OMP, attempt-local
  // PATH wrapper for Freehand, both reading the same immutable snapshot.
  const runDir = join(root, "run");
  mkdirSync(runDir, { recursive: true });
  const attempt = { id: "attempt-wire", budget: { ...budget, immutable: true }, budget_path: join(runDir, "label.log.budget.json") };
  const ompSetup = prepareAttemptReminders({ harness: "omp" }, { log: join(runDir, "label.log"), attempt: attempt as never })!;
  assert.equal(ompSetup.available, true);
  assert.equal(ompSetup.omp_args[0], "-e");
  assert.match(ompSetup.omp_args[1], /deadline-reminder\.mjs$/);
  assert.equal(ompSetup.env.TESSELATE_ATTEMPT_BUDGET, attempt.budget_path);
  assert.match(ompSetup.env.TESSELATE_ATTEMPT_REMINDERS, /label\.log\.reminders\.json$/);
  assert.equal(prepareAttemptReminders({ harness: "omp" }, { log: join(runDir, "label.log"), attempt: { id: "no-budget" } as never }), undefined);
  const freehandSetup = prepareAttemptReminders({ harness: "freehand" }, { log: join(runDir, "label.log"), attempt: attempt as never })!;
  assert.equal(freehandSetup.available, true);
  assert.equal(freehandSetup.omp_args.length, 0);
  const wrapper = join(freehandSetup.env.PATH.split(":")[0], "bash");
  assert.equal(freehandSetup.env.PATH.split(":")[0], join(runDir, "reminder-attempt-wire"));
  assert.ok(readFileSync(wrapper, "utf8").includes("exec \"$runtime\" \"$shim\" \"$real_bash\" \"$@\""));
  assert.equal(readFileSync(wrapper, "utf8").includes("TESSELATE_DEADLINE_SHIM"), true);

  // One attempt's cadence cannot leak into another attempt's wrapper.
  writeBudget({ attempt_id: "attempt-freehand-1" });
  const first = run("true");
  assert.ok(noteLine(first.stderr));
  const firstState = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(firstState.attempt_id, "attempt-freehand-1");
  writeBudget({ attempt_id: "attempt-freehand-2", started_at: new Date().toISOString(),
    deadline_at: new Date(Date.now() + 1_200_000).toISOString() });
  rmSync(statePath, { force: true });
  const second = run("true");
  assert.equal(noteLine(second.stderr), false, "a new attempt starts its own cadence");
  assert.equal(JSON.parse(readFileSync(statePath, "utf8")).attempt_id, "attempt-freehand-2");
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log("PASS Freehand clock wrapper: output, exit status, signals, quoting, pipelines, redirection, nested shells, large output, fallbacks, attempt isolation");
