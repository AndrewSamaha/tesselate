import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRun, IntakeRejected } from "../tesselate.ts";
import type { Config, Spec } from "../tesselate.ts";

// A deterministic coordinator boundary for the intent-retry rules. It stores
// real request bytes per idempotency key, so a replay cannot create a second
// run and an invalid request leaves no run behind.
const fakeCli = String.raw`#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const a = process.argv.slice(2), opt = key => a[a.indexOf(key) + 1];
const state = opt('--state-dir'), dbPath = path.join(state, 'fake-db.json');
const db = fs.existsSync(dbPath) ? JSON.parse(fs.readFileSync(dbPath, 'utf8')) : { runs: [], creates: {}, creates_called: 0, supervision: {} };
const id = () => '00000000-0000-4000-8000-' + Math.random().toString(16).slice(2, 14).padStart(12, '0');
const reply = value => { fs.writeFileSync(dbPath, JSON.stringify(db)); process.stdout.write(JSON.stringify(value) + '\n'); };
const fail = text => { process.stderr.write('tesselate: ' + text + '\n'); process.exit(2); };
const params = a.includes('--params') ? JSON.parse(opt('--params')) : {};
const callAt = a.indexOf('call'), command = callAt >= 0 ? a[callAt + 1].replace('tesselate.v1.', '') : '';
const key = opt('--idempotency-key');
if (a.includes('project') && a.includes('ensure')) {
  reply({ project_id: '00000000-0000-4000-8000-000000000001', repository_id: '00000000-0000-4000-8000-000000000002',
    canonical_path: opt('--repo'), min_independent_reviewers: 1 });
} else if (command === 'runs.list') {
  if (process.env.FAKE_BARRIER === '1') {
    fs.writeFileSync(path.join(state, 'barrier-' + process.pid), '');
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (fs.readdirSync(state).filter(name => name.startsWith('barrier-')).length >= 2) break;
      cp.execFileSync('sleep', ['0.01']);
    }
  }
  reply({ items: db.runs, next_cursor: null });
  } else if (command === 'runs.create') {
  db.creates_called++;
  const request = JSON.stringify(params);
  if (process.env.FAKE_FAIL_BEFORE_CREATE === '1' && !db.creates[key]) {
    process.stderr.write('simulated crash before the create committed\n'); process.exit(79);
  }
  if (db.creates[key]) {
    if (db.creates[key].request !== request) fail('idempotency key reused with a different request');
    reply({ value: db.creates[key].run, replayed: true, event_id: 'replayed' });
  } else if (process.env.FAKE_REJECT_CREATE === '1' && params.goal.includes('DOWNSTREAM_REJECT')) {
    fail('invalid request: invalid or oversized goal');
  } else {
    const run = { id: id(), project_id: params.project_id, goal: params.goal, status: 'active',
      limits: { max_task_retries: 2, max_review_rounds: 3, max_concurrent_assignments: 2, max_duration_hours: 24 } };
    db.runs.push(run);
    db.creates[key] = { request, run };
    fs.writeFileSync(dbPath, JSON.stringify(db));
    if (process.env.FAKE_FAIL_AFTER_CREATE === '1') { process.stderr.write('simulated lost acknowledgement\n'); process.exit(79); }
    if (process.env.FAKE_SLOW_CREATE === '1') cp.execFileSync('sleep', ['0.4']);
    reply({ value: run, replayed: false, event_id: 'created' });
  }
} else if (command === 'supervision.snapshot') {
  reply(db.supervision[params.run_id] ?? null);
} else if (command === 'supervision.command') {
  const command = params.command, previous = db.supervision[params.run_id];
  if (command.kind === 'initialize') {
    if (previous) fail('invalid request: already initialized');
    if (process.env.FAKE_REJECT_INIT === '1' && command.specification.goal.includes('INITIALIZE_REJECT')) {
      fail('invalid request: invalid or oversized goal');
    }
    const state = { version: 1, revisions: [{ revision: 1, content: command.specification, source: command.source }],
      checkpoints: [], attempts: [], previews: [], actions: [], deliveries: [] };
    db.supervision[params.run_id] = state;
    reply({ value: state, replayed: false, event_id: 'initialized' });
  } else {
    if (!previous) fail('invalid request: run is not initialized');
    reply({ value: previous, replayed: false, event_id: 'projected' });
  }
} else if (command === 'tasks.create') {
  db.taskCreates ??= {};
  if (!db.taskCreates[key]) {
    db.taskCreates[key] = { id: id(), run_id: params.run_id, status: 'ready' };
    if (process.env.FAKE_FAIL_AFTER_TASK === '1') {
      fs.writeFileSync(dbPath, JSON.stringify(db));
      process.stderr.write('simulated crash after task creation\n'); process.exit(79);
    }
  }
  reply({ value: db.taskCreates[key], replayed: true, event_id: 'task' });
} else {
  fail('unsupported fake operation ' + command + ' ' + a.join(' '));
}
`;

type Fixture = { config: Config; repo: string; base: string; state: string; db: () => any; root: string };

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "tess-intake-"));
  const repo = join(root, "repo"), state = join(root, "state"), bin = join(root, "bin");
  mkdirSync(repo); mkdirSync(state); mkdirSync(bin);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "README.md"), "base\n");
  git(repo, "add", "README.md");
  git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Base");
  const binary = join(bin, "tesselate");
  writeFileSync(binary, fakeCli, { mode: 0o755 });
  const supervisor = join(state, "supervisor.token");
  writeFileSync(supervisor, "fixture", { mode: 0o600 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const canonical = realpathSync(repo);
  return { config: { binary, state_dir: state, workspace_root: root, supervisor_credential_file: supervisor },
    repo: canonical, base: git(canonical, "rev-parse", "main"), state, root,
    db: () => JSON.parse(readFileSync(join(state, "fake-db.json"), "utf8")) };
}

function spec(goal: string): Spec {
  return { goal, acceptance_criteria: "the feature is recorded", constraints: "",
    validation_command: "git diff --exit-code HEAD -- README.md", base_branch: "main", supervision: { enabled: true } };
}

const previous = { PATH: process.env.PATH, REJECT_CREATE: process.env.FAKE_REJECT_CREATE,
  REJECT_INIT: process.env.FAKE_REJECT_INIT, FAIL_AFTER: process.env.FAKE_FAIL_AFTER_CREATE,
  FAIL_BEFORE: process.env.FAKE_FAIL_BEFORE_CREATE, FAIL_TASK: process.env.FAKE_FAIL_AFTER_TASK,
  BARRIER: process.env.FAKE_BARRIER, SLOW: process.env.FAKE_SLOW_CREATE };
try {
  // A deterministic client rejection happens before any intent or coordinator
  // run exists, and the corrected request starts normally.
  {
    const f = fixture();
    await assert.rejects(createRun(f.config, f.repo, spec("x".repeat(4001)), undefined, undefined, f.base), IntakeRejected);
    assert.equal(existsSync(join(f.state, "omp-runs", "intents")), false, "a rejected new start writes no intent");
    const run = await createRun(f.config, f.repo, spec("corrected goal"), undefined, undefined, f.base);
    assert.equal(run.spec.goal, "corrected goal");
    assert.equal(f.db().runs.length, 1);
    rmSync(f.root, { recursive: true, force: true });
  }

  // A downstream rejection at run creation is authoritative. The rejected
  // intent is archived, no run exists, and the next corrected start is clean.
  {
    const f = fixture();
    process.env.FAKE_REJECT_CREATE = "1";
    await assert.rejects(createRun(f.config, f.repo, spec("DOWNSTREAM_REJECT goal"), undefined, undefined, f.base),
      (error: unknown) => error instanceof IntakeRejected && error.no_run === true && /no run was created/i.test(error.message));
    delete process.env.FAKE_REJECT_CREATE;
    assert.equal(f.db().runs.length, 0);
    assert.equal(readdirSync(join(f.state, "omp-runs", "intents")).filter(name => name.endsWith(".json")).length, 0,
      "the active intent path is clear");
    assert.equal(readdirSync(join(f.state, "omp-runs", "intents", "rejected")).length, 1,
      "the rejected request is retained for audit");
    await createRun(f.config, f.repo, spec("corrected after downstream rejection"), undefined, undefined, f.base);
    assert.equal(f.db().runs.length, 1);
    rmSync(f.root, { recursive: true, force: true });
  }

  // A run created before a downstream initialize rejection has no recorded
  // work. The corrected start reuses its id, key, base, and budget in place.
  {
    const f = fixture();
    process.env.FAKE_REJECT_INIT = "1";
    await assert.rejects(createRun(f.config, f.repo, spec("INITIALIZE_REJECT original goal"), undefined, undefined, f.base),
      (error: unknown) => error instanceof IntakeRejected && Boolean(error.run_id) && /key, lineage, and budget are preserved/.test(error.message));
    const original = f.db();
    assert.equal(original.runs.length, 1);
    assert.equal(original.creates_called, 1);
    const pending = JSON.parse(readFileSync(join(f.state, "omp-runs", "intents",
      `${createHashName(f.repo)}.json`), "utf8"));
    assert.equal(pending.run_id, original.runs[0].id, "the rejected setup kept its linked run");
    delete process.env.FAKE_REJECT_INIT;
    const correctedSpec = spec("corrected implementation goal");
    const corrected = await createRun(f.config, f.repo, correctedSpec, undefined, undefined, undefined, { spec: correctedSpec });
    assert.equal(corrected.run_id, original.runs[0].id, "the corrected start reuses the one run");
    const after = f.db();
    assert.equal(after.runs.length, 1, "no second run is created");
    assert.equal(after.creates_called, 1, "run creation is not replayed");
    assert.equal(after.supervision[corrected.run_id].revisions.at(-1).content.goal, "corrected implementation goal",
      "the coordinator initialized the corrected specification");
    assert.equal(existsSync(join(f.state, "omp-runs", "intents", `${createHashName(f.repo)}.json`)), false,
      "the completed setup clears the active handoff");
    rmSync(f.root, { recursive: true, force: true });
  }

  // A crash before the coordinator commits preserves the intent. The retry
  // creates the one run that request was always entitled to.
  {
    const f = fixture();
    process.env.FAKE_FAIL_BEFORE_CREATE = "1";
    await assert.rejects(createRun(f.config, f.repo, spec("crash before create"), undefined, undefined, f.base), /exited 79/);
    delete process.env.FAKE_FAIL_BEFORE_CREATE;
    assert.equal(f.db().runs.length, 0);
    const run = await createRun(f.config, f.repo, spec("crash before create"), undefined, undefined, f.base);
    assert.equal(f.db().runs.length, 1);
    assert.equal(run.run_id, f.db().runs[0].id);
    assert.equal(existsSync(join(f.state, "omp-runs", "intents", `${createHashName(f.repo)}.json`)), false);
    rmSync(f.root, { recursive: true, force: true });
  }

  // A crash after the run and its task were created resumes the same run. The
  // task creation is idempotent, so no second task or run appears.
  {
    const f = fixture();
    process.env.FAKE_FAIL_AFTER_TASK = "1";
    await assert.rejects(createRun(f.config, f.repo, spec("crash after task creation"), undefined, undefined, f.base), /exited 79/);
    delete process.env.FAKE_FAIL_AFTER_TASK;
    assert.equal(f.db().runs.length, 1);
    const run = await createRun(f.config, f.repo, spec("crash after task creation"), undefined, undefined, f.base);
    assert.equal(f.db().runs.length, 1);
    assert.equal(Object.keys(f.db().taskCreates).length, 1);
    assert.equal(run.run_id, f.db().runs[0].id);
    assert.equal(existsSync(join(f.state, "omp-runs", "intents", `${createHashName(f.repo)}.json`)), false);
    rmSync(f.root, { recursive: true, force: true });
  }

  // A lost create acknowledgement leaves the same idempotency identity. The
  // retry replays it and cannot create a second run.
  {
    const f = fixture();
    process.env.FAKE_FAIL_AFTER_CREATE = "1";
    await assert.rejects(createRun(f.config, f.repo, spec("lost acknowledgement"), undefined, undefined, f.base), /exited 79/);
    delete process.env.FAKE_FAIL_AFTER_CREATE;
    assert.equal(f.db().runs.length, 1);
    const run = await createRun(f.config, f.repo, spec("lost acknowledgement"), undefined, undefined, f.base);
    assert.equal(run.run_id, f.db().runs[0].id);
    assert.equal(f.db().runs.length, 1);
    assert.equal(existsSync(join(f.state, "omp-runs", "intents", `${createHashName(f.repo)}.json`)), false);
    rmSync(f.root, { recursive: true, force: true });
  }

  // Two concurrent starts share one intent path. The second cannot create a
  // second run; its message names the supported retry.
  {
    const f = fixture();
    process.env.FAKE_BARRIER = "1";
    process.env.FAKE_SLOW_CREATE = "1";
    const outcome = await Promise.allSettled([
      createRun(f.config, f.repo, spec("concurrent start"), undefined, undefined, f.base),
      createRun(f.config, f.repo, spec("concurrent start"), undefined, undefined, f.base),
    ]);
    delete process.env.FAKE_BARRIER;
    delete process.env.FAKE_SLOW_CREATE;
    const fulfilled = outcome.filter(item => item.status === "fulfilled");
    const rejected = outcome.filter(item => item.status === "rejected") as PromiseRejectedResult[];
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.match(String(rejected[0].reason?.message ?? rejected[0].reason), /Another Tesselate start is already setting up this repository/);
    assert.equal(f.db().runs.length, 1);
    rmSync(f.root, { recursive: true, force: true });
  }

  console.log("intake recovery passed");
} finally {
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  };
  restore("PATH", previous.PATH);
  restore("FAKE_REJECT_CREATE", previous.REJECT_CREATE);
  restore("FAKE_REJECT_INIT", previous.REJECT_INIT);
  restore("FAKE_FAIL_AFTER_CREATE", previous.FAIL_AFTER);
  restore("FAKE_FAIL_BEFORE_CREATE", previous.FAIL_BEFORE);
  restore("FAKE_FAIL_AFTER_TASK", previous.FAIL_TASK);
  restore("FAKE_BARRIER", previous.BARRIER);
  restore("FAKE_SLOW_CREATE", previous.SLOW);
}

function createHashName(repo: string): string {
  return createHash("sha256").update(repo).digest("hex");
}
