import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Config, UIOps } from "./tesselate.ts";
import faults from "./tests/fixtures/faults.cjs";
import evidence from "./tests/fixtures/evidence.cjs";
const here = dirname(fileURLToPath(import.meta.url));

// A fake CLI and fake OMP process, but real Git worktrees/commits. Never calls a model.
const fakeCli = String.raw`#!/usr/bin/env node
const fs = require('node:fs'), cp = require('node:child_process'), path = require('node:path'), crypto = require('node:crypto');
const a = process.argv.slice(2), opt = key => a[a.indexOf(key)+1];
const stateDir = opt('--state-dir'), cred = opt('--credential-file');
const dbPath = path.join(stateDir, 'fixture-db.json');
const db = fs.existsSync(dbPath) ? JSON.parse(fs.readFileSync(dbPath,'utf8')) : { reviews: [], rounds: [], credentials: {}, workspaces: {} };
const id = () => crypto.randomUUID();
const git = (repo, ...args) => cp.execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
const reply = value => { fs.writeFileSync(dbPath,JSON.stringify(db)); process.stdout.write(JSON.stringify(value)+'\n'); };
const idx = a.indexOf('call'), command = idx >= 0 ? a[idx+1].replace('tesselate.v1.','') : '';
const params = idx >= 0 ? JSON.parse(opt('--params')) : {};
const actor = db.credentials[cred]?.actor;
if (a.includes('project') && a.includes('ensure')) reply({project_id:'00000000-0000-4000-8000-000000000001',repository_id:'00000000-0000-4000-8000-000000000002',canonical_path:opt('--repo')});
else if (a.includes('credential') && a.includes('issue')) {
  const key=opt('--idempotency-key');
  db.issues??={};
  if(db.issues[key]) {
    const issued=db.issues[key];
    reply({actor_id:issued.actor_id,session_id:issued.session_id,credential_file:null,credential:null,replayed:true});
  } else {
    const actor_id=id(),session_id=id(),credential_file=path.join(stateDir,'credentials',session_id+'.token');
    fs.mkdirSync(path.dirname(credential_file),{recursive:true});fs.writeFileSync(credential_file,'role-only',{mode:0o600});
    db.credentials[credential_file]={actor:actor_id,role:opt('--role')};
    db.issues[key]={actor_id,session_id};
    fs.writeFileSync(dbPath,JSON.stringify(db));
    if(process.env.FIXTURE_FAIL_AFTER_CODER_ISSUE==='1' && opt('--role')==='coder') process.exit(79);
    reply({actor_id,credential_file,session_id,credential:'intentionally-never-logged',replayed:false});
  }
}
else if (a.includes('artifact') && a.includes('export')) reply({run_id:opt('--run-id'),references:[]});
else if (command === 'runs.list') reply({items:db.run ? [db.run] : [],next_cursor:null});
else if (command === 'runs.create') {
  const key=opt('--idempotency-key');
  if(db.run) {
    if(db.runKey !== key) throw Error('attempted duplicate run');
    reply({value:db.run});
  } else {
    db.run={id:id(),project_id:params.project_id,goal:params.goal,status:'active',
      limits:{max_task_retries:2,max_review_rounds:process.env.FIXTURE_LOW_REVIEW_BUDGET==='1'?1:3}};
    db.runKey=key;db.runCreateCount=1;
    fs.writeFileSync(dbPath,JSON.stringify(db)); // Simulated crash after durable coordinator commit.
    if(process.env.FIXTURE_FAIL_AFTER_RUN_CREATE==='1') process.exit(79);
    reply({value:db.run});
  }
}
else if (command === 'tasks.create') { db.task={id:id(),run_id:params.run_id,status:'ready'};reply({value:db.task}); }
else if (command === 'tasks.list') reply({items:db.task ? [db.task] : [],next_cursor:null});
else if (command === 'tasks.assign') {
  if (!['ready','revision_required'].includes(db.task.status)) throw Error('assignment requires ready/revision_required task');
  db.task.status='assigned'; db.task.owner=params.assignee;reply({value:db.task});
}
else if (command === 'tasks.claim') {db.task.status='coding';reply({value:db.task});}
else if (command === 'sessions.renew') reply({value:new Date(Date.now()+12*3600000).toISOString()});
else if (command === 'assignments.lease.renew') reply({value:{assignment_id:id(),task_id:params.task_id,expires_at:new Date(Date.now()+120000).toISOString()}});
else if (command === 'workspaces.request') {
  const ws={id:id(),path:path.join(stateDir,'workspaces',id()),base_commit:params.base_commit,task_id:params.task_id,repository_id:params.repository_id};
  fs.mkdirSync(path.dirname(ws.path),{recursive:true});git(process.env.FIXTURE_REPO,'worktree','add','-b','task-'+ws.id,ws.path,ws.base_commit);
  db.workspaces[ws.id]=ws;reply({value:ws});
}
else if (command === 'workspaces.inspect') {
  const ws=db.workspaces[params.workspace_id], head=git(ws.path,'rev-parse','HEAD');
  reply({workspace:ws,head:{repository_id:ws.repository_id,commit_id:head},clean:git(ws.path,'status','--porcelain','--ignored=traditional')==='',capture_ready:git(ws.path,'status','--porcelain')===''});
}
else if (command === 'workspaces.commits.capture') {
  const key=opt('--idempotency-key');
  db.captures??={};
  if (db.captures[key]) reply({value:db.captures[key]});
  else {
    const ws=db.workspaces[params.workspace_id];
    const refs=git(ws.path,'rev-list','--reverse',ws.base_commit+'..'+params.expected_head).split('\n').filter(Boolean)
      .map(commit_id=>({repository_id:ws.repository_id,commit_id}));
    db.captures[key]=refs;fs.writeFileSync(dbPath,JSON.stringify(db));
    if (process.env.FIXTURE_FAIL_AFTER_CAPTURE==='1') process.exit(79);
    reply({value:refs});
  }
}
else if (command === 'tasks.submit') {db.task.status='submitted';db.task.submitted_commits=params.commits;reply({value:db.task});}
else if (command === 'reviews.request') {
  db.task.status='in_review';const round={id:id(),round:db.rounds.length+1,task_id:params.task_id,commit_refs:params.commit_refs};
  db.rounds.push(round);reply({value:round});
}
else if (command === 'reviews.rounds.list') reply({items:db.rounds,next_cursor:null});
else if (command === 'reviews.list') reply({items:db.reviews,next_cursor:null});
else if (command === 'reviews.submit') {
  if(db.credentials[cred].role !== 'reviewer') throw Error('review used non-reviewer credential');
  const review={...params,id:id(),reviewer:actor};db.reviews.push(review);reply({value:review});
}
else if (command === 'reviews.disposition') { db.dispositions=params.dispositions;db.task.status='revision_required';reply({value:db.task}); }
else if (command === 'tasks.repair') {
  db.repairs=(db.repairs??0)+1;
  db.task.status='revision_required';
  db.run.limits={max_task_retries:Math.max(db.run.limits.max_task_retries,db.task.attempts??0),max_review_rounds:Math.max(db.run.limits.max_review_rounds,2)};
  reply({value:{run:db.run,task:db.task}});
}
else if (command === 'tasks.disposition') {db.task.status='completed';reply({value:db.task});}
else if (command === 'runs.complete') {db.run.status='completed';reply({value:db.run});}
else if (command === 'runs.driver.attach') {db.run.driver={actor_id:'fixture-driver',session_id:id(),attached_at:new Date().toISOString(),detached_at:null};reply({value:db.run});}
else if (command === 'runs.driver.decision') {db.decisions??=[];db.decisions.push(params.decision);reply({value:null});}
else if (command === 'omp.events.record') {
  if (cred !== path.join(stateDir,'supervisor.token') || params.run_id !== db.run.id) throw Error('wrong OMP timeline scope');
  db.timeline??=[];
  const key=opt('--idempotency-key');
  const prior=db.timeline.find(record=>record.key===key);
  if(prior && JSON.stringify(prior.event)!==JSON.stringify(params.event)) throw Error('timeline replay changed payload');
  if(!prior) db.timeline.push({key,event:params.event});
  reply({value:null});
}
else throw Error('unsupported fixture operation '+command+' '+a.join(' '));
`;

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

function copyExtension(dir: string, source = here): string {
  for (const name of ["tesselate.ts", "workflow.ts", "roles.ts"]) copyFileSync(join(source, name), join(dir, name));
  // A prebuilt target checkout may predate the reminder assets; delivery then
  // falls back to the prompt and snapshot.
  for (const name of ["deadline.mjs", "deadline-reminder.mjs"]) {
    if (existsSync(join(source, name))) copyFileSync(join(source, name), join(dir, name));
  }
  return join(dir, "tesselate.ts");
}

function requireHooks<T extends object>(extension: T, modulesDir: string): T {
  return new Proxy(extension, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof property === "string" && value === undefined) {
        throw new Error(`Target workflow modules at ${modulesDir} do not export required hook ${property}; this checkout is incompatible with the simulation harness.`);
      }
      return value;
    },
  });
}

function installWorker(bin: string): void {
  const worker = join(bin, "omp");
  copyFileSync(join(here, "tests/fixtures/worker.cjs"), worker);
  chmodSync(worker, 0o755);
  copyFileSync(join(here, "tests/fixtures/review-mutations.cjs"), join(bin, "review-mutations.cjs"));
}

function installLauncher(bin: string, mode: "result" | "detached" | "stock" = "result"): void {
  copyFileSync(join(here, "tests/fixtures/launcher.cjs"), join(bin, "fixture-launcher.cjs"));
  writeFileSync(join(bin, "freehand"), `#!/usr/bin/env node
process.env.FIXTURE_LAUNCHER_MODE = ${JSON.stringify(mode)};
require("./fixture-launcher.cjs");
`, { mode: 0o755 });
}

const fixtureZod = { object: () => ({}), string: () => ({ optional: () => ({}) }), enum: () => ({}),
  boolean: () => ({ optional: () => ({}) }), number: () => ({ optional: () => ({}) }),
  array: (_item: unknown) => ({ optional: () => ({}) }) };

type FeatureTool = (callId: string, params: Record<string, string>, signal: undefined, update: undefined, ctx: unknown) =>
  Promise<{ content: Array<{ text: string }>; details?: unknown; isError?: boolean }>;

type OmpMessageEnd = (event: { message: { role: "user" | "toolResult"; content: unknown; toolName?: string;
  toolCallId?: string; isError?: boolean; details?: unknown } }, ctx: unknown) => Promise<void>;

export async function runSmoke(trackIgnored = false, trailingReview = false, retryReview = false, workerModel = "", repairReview = false, blockUX = false): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "tesselate-omp-fixture-"));
  const previousPath = process.env.PATH;
  const previousRepo = process.env.FIXTURE_REPO;
  const previousState = process.env.FIXTURE_STATE;
  const previousCrash = process.env.FIXTURE_FAIL_AFTER_RUN_CREATE;
  const previousIssueCrash = process.env.FIXTURE_FAIL_AFTER_CODER_ISSUE;
  const previousCaptureCrash = process.env.FIXTURE_FAIL_AFTER_CAPTURE;
  const previousTracked = process.env.FIXTURE_TRACK_IGNORED;
  const previousTrailing = process.env.FIXTURE_TRAILING_REVIEW;
  const previousRetry = process.env.FIXTURE_RETRY_REVIEW;
  const previousLowBudget = process.env.FIXTURE_LOW_REVIEW_BUDGET;
  const previousBadPlanner = process.env.FIXTURE_BAD_PLANNER;
  if (repairReview) process.env.FIXTURE_LOW_REVIEW_BUDGET = "1";
  try {
    const home = join(root, "home"), workspace_root = join(home, "Development"), repo = join(workspace_root, "sample"), state_dir = join(workspace_root, ".tesselate");
    const ext = join(home, ".omp", "agent", "extensions");
    mkdirSync(repo, { recursive: true }); mkdirSync(ext, { recursive: true }); mkdirSync(state_dir, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "README.md"), "starting point\n");
    writeFileSync(join(repo, ".gitignore"), ".env*\n/packages/content/.revisions/\n/.workmux-local/\n");
    git(repo, "add", "README.md", ".gitignore");
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Base");
    const mainHead = git(repo, "rev-parse", "main");
    writeFileSync(join(repo, ".env"), "fixture-secret=not-for-reviewers\n", { mode: 0o600 });
    mkdirSync(join(repo, "packages/content/.revisions"), { recursive: true });
    writeFileSync(join(repo, "packages/content/.revisions/snapshot.json"), "{\"id\":1}\n");
    const bin = join(root, "bin"); mkdirSync(bin);
    const binary = join(bin, "tesselate");
    if (trackIgnored) process.env.FIXTURE_TRACK_IGNORED = "1";
    writeFileSync(binary, fakeCli, { mode: 0o755 });
    installWorker(bin);
    process.env.PATH = bin + ":" + previousPath;
    process.env.FIXTURE_REPO = repo; process.env.FIXTURE_STATE = state_dir;
    const supervisor_credential_file = join(state_dir, "supervisor.token");
    writeFileSync(supervisor_credential_file, "supervisor-token", { mode: 0o600 });
    const extPath = copyExtension(ext);
    writeFileSync(join(ext, "tesselate.config.json"), JSON.stringify({ binary, state_dir, workspace_root, supervisor_credential_file }), { mode: 0o600 });
    const canonicalRepo = realpathSync(repo);
    const policyDir = join(state_dir, "projects", createHash("sha256").update(canonicalRepo).digest("hex"));
    mkdirSync(policyDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(policyDir, "omp-provisioning.json"), JSON.stringify({
      version: 1, repository: canonicalRepo, integration: { copy: [".env", ".env.local", "packages/content/.revisions"] }
    }), { mode: 0o600 });
    const extension = (await import(pathToFileURL(extPath).href)).default;
    let inputHandler: ((event: { text: string; source: string }, ctx: unknown) => Promise<unknown>) | undefined;
    let messageEnd!: OmpMessageEnd;
    let tool: { name: string; execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }>; details?: unknown }> } | undefined;
    const messages: string[] = [];
    const notifications: string[] = [];
    const repairPrompts: string[] = [];
    const ui = { input: async (question: string) => question.startsWith("Acceptance") ? "feature.txt is committed" : "no shared-service tests",
      select: async (question: string, choices: string[]) => {
        if (question.includes("stopped:")) {
          repairPrompts.push(question);
          if (!repairReview) throw new Error(`Unexpected repair prompt: ${question}`);
          return choices[0];
        }
        if (question.startsWith("What UI/UX")) return choices[0];
        return question.startsWith("Which repository") ? "sample" : question.startsWith("Resume") ? choices[0] : "main";
      },
      confirm: async () => true, notify: () => {} };
    let featureCommand: ((args: string, ctx: { cwd: string; ui: typeof ui }) => Promise<void>) | undefined;
    const resumeUi = { ...ui, input: async () => { throw new Error("Resume must not ask for a new specification."); },
      select: async (question: string, choices: string[]) => {
        if (question.startsWith("Which repository")) return "sample";
        if (question.startsWith("Which Tesselate feature")) return choices[0];
        if (question.includes("stopped:")) {
          repairPrompts.push(question);
          return choices[0];
        }
        throw new Error(`Unexpected resume selection: ${question}`);
      }, notify: (message: string) => { notifications.push(message); } };
    const pi = { zod: fixtureZod, on: (event: string, handler: typeof inputHandler | OmpMessageEnd) => {
      if (event === "input") inputHandler = handler as typeof inputHandler;
      if (event === "message_end") messageEnd = handler as OmpMessageEnd;
    },
      registerCommand: (name: string, definition: { handler: NonNullable<typeof featureCommand> }) => { if (name === "feature") featureCommand = definition.handler; },
      registerTool: (definition: NonNullable<typeof tool>) => { if (definition.name === "tesselate_feature_start") tool = definition; },
      sendUserMessage: (message: string) => { messages.push(message); } };
    // The test intentionally imports the installed extension by its runtime-selected user path.
    extension(pi as unknown as Parameters<typeof extension>[0]);
    const normalChatUi = { ...ui, input: async () => { throw new Error("Ordinary chat must not open intake forms"); },
      select: async () => { throw new Error("Ordinary chat must not prompt for a repository"); } };
    for (const text of ["What do you think of this feature?", "Build a feature for this repo that writes feature.txt"]) {
      assert.equal(await inputHandler?.({ source: "interactive", text }, { cwd: workspace_root, ui: normalChatUi }), undefined);
    }
    assert.deepEqual(messages, []);
    assert.ok(tool);
    assert.ok(featureCommand);
    const proposal = { goal: blockUX ? "Blocked UI fixture" : "Write feature.txt", acceptance_criteria: "feature.txt is committed", constraints: "no shared-service tests", validation_command: "git diff --exit-code HEAD -- README.md" };
    const missing = await tool!.execute("call", { ...proposal, validation_command: "" }, undefined, undefined, { cwd: workspace_root, ui: {
      ...ui, input: async () => "", confirm: async () => { throw new Error("Unproposed validation must not start a run"); }
    } });
    assert.match(missing.content[0].text, /No validation command selected/);
    const cancelled = await tool!.execute("call", { ...proposal, validation_command: undefined }, undefined, undefined, { cwd: workspace_root, ui: {
      ...ui, input: async () => undefined, confirm: async () => { throw new Error("Cancelled validation must not start a run"); }
    } });
    assert.match(cancelled.content[0].text, /cancelled; no run started/);
    const unsafe = await tool!.execute("call", { ...proposal, validation_command: "git push" }, undefined, undefined, { cwd: workspace_root, ui: {
      ...ui, input: async () => { throw new Error("A proposed build should not prompt for a command"); },
      confirm: async () => { throw new Error("Rejected validation must not start a run"); },
    } });
    assert.match(unsafe.content[0].text, /no shell chaining, push, merge, or shared services.*No run started/);
    // The request itself approves the start. The remaining human gate is the
    // provisioning capability; declining it must not start a run.
    const denied = await tool!.execute("call", proposal, undefined, undefined, { cwd: workspace_root, ui: {
      ...ui, confirm: async (question: string) => {
        if (!/Approve copying these Git-ignored paths/.test(question)) throw new Error(`Unexpected confirmation: ${question}`);
        return false;
      }
    } });
    assert.match(denied.content[0].text, /provisioning was not approved; no run started/);
    const confirmations: string[] = [];
    process.env.FIXTURE_FAIL_AFTER_RUN_CREATE = "1";
    const modelContext = workerModel ? { model: { provider: workerModel.split("/")[0], id: workerModel.split("/").slice(1).join("/") } } : {};
    const interrupted = await tool!.execute("call", proposal, undefined, undefined, { cwd: workspace_root, ...modelContext, ui: {
      ...ui, input: async () => { throw new Error("A proposed build should not prompt for a command"); }, confirm: async (question: string) => {
        confirmations.push(question);
        return true;
      }
    } });
    assert.match(interrupted.content[0].text, /paused/);
    assert.ok(confirmations.some(question => /Approve copying these Git-ignored paths into integration worktrees/.test(question) && /Missing optional: .env.local/.test(question)));
    assert.ok(existsSync(join(state_dir, "omp-runs", "intents")), interrupted.content[0].text);
    assert.equal(readdirSync(join(state_dir, "omp-runs", "intents")).length, 1);
    delete process.env.FIXTURE_FAIL_AFTER_RUN_CREATE;
    assert.match(interrupted.content[0].text, /exited 79/, "the simulated post-commit crash, not an unrelated error, must pause setup");
    const interruptedRun = JSON.parse(readFileSync(join(state_dir, "fixture-db.json"), "utf8")).run.id;
    const workerLog = join(state_dir, "worker-launches.jsonl");
    const readLaunches = () => readFileSync(workerLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
    process.env.FIXTURE_BAD_PLANNER = "1";
    await featureCommand!("resume", { cwd: workspace_root, ui: resumeUi });
    assert.ok(notifications.some(message => /Planner B did not produce a valid result/.test(message)));
    const proposals = readLaunches();
    assert.deepEqual(proposals.map(worker => worker.role).sort(), ["UX designer", "planner", "planner"]);
    assert.equal(new Set(proposals.map(worker => worker.cwd)).size, 3);
    assert.ok(proposals.every(worker => worker.start === mainHead && worker.readOnly));
    delete process.env.FIXTURE_BAD_PLANNER;
    if (blockUX) {
      notifications.length = 0;
      await featureCommand!("resume", { cwd: workspace_root, ui: resumeUi });
      assert.ok(notifications.some(message => /Planning blocked: Approved spec leaves acceptance feedback ambiguous\. No coder was started/.test(message)));
      assert.ok(readLaunches().every(worker => worker.role !== "coder"));
      assert.equal(JSON.parse(readFileSync(join(state_dir, "fixture-db.json"), "utf8")).task.status, "ready");
      return;
    }
    notifications.length = 0;
    // A second interruption after role-token persistence replays issuance without the secret.
    const { startFeature } = await import(pathToFileURL(extPath).href);
    const config = { binary, state_dir, workspace_root, supervisor_credential_file };
    const spec = { goal: "Write feature.txt", acceptance_criteria: "feature.txt is committed", constraints: "", validation_command: "git diff --exit-code HEAD -- README.md", base_branch: "" };
    process.env.FIXTURE_FAIL_AFTER_CODER_ISSUE = "1";
    await featureCommand!("resume", { cwd: workspace_root, ui: resumeUi });
    assert.ok(notifications.some(message => /Tesselate paused/.test(message)));
    notifications.length = 0;
    delete process.env.FIXTURE_FAIL_AFTER_CODER_ISSUE;
    process.env.FIXTURE_FAIL_AFTER_CAPTURE = "1";
    await assert.rejects(startFeature(config, repo, spec, ui), /exited 79/);
    const interruptedRecord = JSON.parse(readFileSync(join(state_dir, "omp-runs", interruptedRun, "record.json"), "utf8"));
    const heartbeatDir = join(state_dir, "omp-runs", interruptedRun, "heartbeat");
    assert.deepEqual(readLaunches().slice(proposals.length).map(worker => worker.role),
      ["planner", "design reconciler", "UX designer", "design reconciler", "coder"]);
    assert.equal(interruptedRecord.plan.recommendation, "B");
    assert.equal(interruptedRecord.plan.reason, "Plan B directly verifies the acceptance criterion.");
    assert.deepEqual(interruptedRecord.plan.ux.states, ["Show success only after acceptance"]);
    const integrationEnv = join(state_dir, "omp-runs", interruptedRun, "integration", ".env");
    assert.equal(readFileSync(integrationEnv, "utf8"), "fixture-secret=not-for-reviewers\n");
    writeFileSync(integrationEnv, "modified locally\n");
    await assert.rejects(startFeature(config, repo, spec, ui), /Existing provisioned file differs/);
    writeFileSync(integrationEnv, "fixture-secret=not-for-reviewers\n");
    delete process.env.FIXTURE_FAIL_AFTER_CAPTURE;
    if (trackIgnored) {
      await featureCommand!(`resume ${interruptedRun}`, { cwd: repo, ui: resumeUi });
      assert.ok(notifications.some(message => /Reviewed commits track a provisioned local path/.test(message)));
      assert.equal(JSON.parse(readFileSync(join(heartbeatDir, "supervisor.json"), "utf8")).state, "failed");
      assert.equal(readFileSync(integrationEnv, "utf8"), "fixture-secret=not-for-reviewers\n");
      assert.equal(git(join(state_dir, "omp-runs", interruptedRun, "integration"), "rev-parse", "HEAD"), mainHead);
      return;
    }
    if (trailingReview) {
      process.env.FIXTURE_TRAILING_REVIEW = "1";
      await featureCommand!("resume", { cwd: repo, ui: resumeUi });
      assert.ok(notifications.some(message => /Reviewer 1 did not end with valid JSON; inspect/.test(message)));
      assert.equal(JSON.parse(readFileSync(join(heartbeatDir, "supervisor.json"), "utf8")).state, "failed");
      const paused = JSON.parse(readFileSync(join(state_dir, "omp-runs", interruptedRun, "record.json"), "utf8"));
      assert.equal(paused.phase, "review");
      assert.equal(JSON.parse(readFileSync(join(state_dir, "fixture-db.json"), "utf8")).reviews.length, 0);
      assert.equal(readLaunches().filter(worker => worker.role === "reviewer").length, 2); // Independent reviewers launch concurrently.
      return;
    }
    if (retryReview) {
      process.env.FIXTURE_RETRY_REVIEW = "1";
      await featureCommand!("resume", { cwd: workspace_root, ui: resumeUi });
      assert.ok(notifications.some(message => /usage limit reached/.test(message)));
      notifications.length = 0;
      delete process.env.FIXTURE_RETRY_REVIEW;
    }
    const modelBeforeRetry = readLaunches().length;
    const retryModel = { provider: "fixture", id: "after-resume" };
    await featureCommand!("resume", { cwd: workspace_root, ui: resumeUi, ...(retryReview ? { model: retryModel } : {}) });
    assert.ok(notifications.some(message => message.includes(`Resuming Tesselate run ${interruptedRun}`)));
    assert.ok(notifications.some(message => message.includes(`Tesselate run ${interruptedRun}: done`)));
    assert.equal(JSON.parse(readFileSync(join(state_dir, "fixture-db.json"), "utf8")).runCreateCount, 1);
    if (retryReview) assert.ok(readdirSync(join(state_dir, "omp-runs", interruptedRun)).some(name => name.startsWith("reviewer-0-round-1.log.attempt-")));
    const record = JSON.parse(readFileSync(join(state_dir, "omp-runs", interruptedRun, "record.json"), "utf8"));
    assert.equal(record.phase, "done");
    const completion = JSON.parse(readFileSync(join(state_dir, "omp-runs", interruptedRun, "completion.json"), "utf8"));
    assert.equal(completion.phase, "done");
    assert.match(completion.summary, /Tesselate run .*: done/);
    assert.ok(messages.some(message => message.includes(`Tesselate run ${interruptedRun}: done`)));
    const readTimeline = () => JSON.parse(readFileSync(join(state_dir, "fixture-db.json"), "utf8")).timeline.map(
      (entry: { event: Record<string, string | number> }) => entry.event);
    const beforeDelivery = readTimeline();
    assert.ok(!beforeDelivery.some((entry: { kind: string }) => entry.kind === "notification_delivered"));
    if (retryReview) {
      const retry = beforeDelivery.filter((entry: { worker?: string }) => entry.worker === "reviewer-0-round-1");
      assert.deepEqual(retry.map((entry: { kind: string }) => entry.kind),
        ["worker_attempt_started", "worker_attempt_finished", "worker_attempt_started", "worker_attempt_finished"]);
      assert.equal(retry[0].attempt_id, retry[1].attempt_id);
      assert.equal(retry[2].attempt_id, retry[3].attempt_id);
      assert.notEqual(retry[0].attempt_id, retry[2].attempt_id);
      assert.equal(retry[1].failure_code, "usage_limit_reached");
      assert.equal(retry[1].exit_code, 1);
      assert.equal(retry[2].model, "fixture/after-resume");
      assert.equal(retry[3].outcome, "succeeded");
      const resumed = beforeDelivery.slice(beforeDelivery.indexOf(retry[1]) + 1, beforeDelivery.indexOf(retry[2])).filter((event: { kind: string }) => event.kind === "run_resumed");
      assert.deepEqual(resumed, [{ kind: "run_resumed", phase: "review", round: 1,
        ...(workerModel ? { previous_model: workerModel } : {}), model: "fixture/after-resume" }]);
    }
    const observer = { cwd: repo, ui, sessionManager: { getSessionId: () => "fixture-driving-session" } };
    await messageEnd({ message: { role: "user", content: [{ type: "text", text: messages.at(-1) }] } }, observer);
    assert.deepEqual(readTimeline().at(-1), { kind: "notification_delivered", channel: "agent_message",
      omp_session_id: "fixture-driving-session" });
    notifications.length = 0;
    await featureCommand!("status", { cwd: workspace_root, ui: resumeUi });
    assert.ok(notifications.some(message => message.includes(`Tesselate run ${interruptedRun}: done`)));
    assert.equal(git(repo, "rev-parse", "main"), mainHead);
    assert.equal(git(record.integration_dir, "rev-parse", "HEAD"), record.last_head);
    assert.equal(statSync(integrationEnv).mode & 0o077, 0);
    assert.equal(readFileSync(join(record.integration_dir, "packages/content/.revisions/snapshot.json"), "utf8"), "{\"id\":1}\n");
    assert.doesNotMatch(readFileSync(join(state_dir, "omp-runs", interruptedRun, "record.json"), "utf8"), /fixture-secret/);
    const launches = readLaunches();
    const implementation = launches.filter(worker => worker.role === "coder" || worker.role === "reviewer");
    assert.deepEqual(implementation.map(item => item.role), retryReview
      ? ["coder", "reviewer", "reviewer", "reviewer", "coder", "reviewer", "reviewer"]
      : ["coder", "reviewer", "reviewer", "coder", "reviewer", "reviewer"]);
    assert.ok(implementation.every(worker => worker.brief === JSON.stringify(interruptedRecord.plan.ux)));
    const [initialCoder, revisionCoder] = launches.filter(worker => worker.role === "coder");
    assert.notEqual(initialCoder.cwd, revisionCoder.cwd);
    assert.equal(revisionCoder.cwd, record.workspace_dir);
    assert.ok(launches.filter(item => item.role === "reviewer").every(item => item.readOnly && item.cwd !== record.workspace_dir && item.workerEnv === "1"));
    assert.ok(launches.every(item => !existsSync(join(item.cwd, ".env")) && !existsSync(join(item.cwd, "packages/content/.revisions"))));
    if (workerModel) assert.ok(launches.slice(0, modelBeforeRetry).every(item => item.model === workerModel));
    if (retryReview) assert.ok(launches.slice(modelBeforeRetry).every(item => item.model === "fixture/after-resume"));
    else if (workerModel) assert.ok(launches.slice(modelBeforeRetry).every(item => item.model === workerModel));
    assert.ok(existsSync(join(record.workspace_dir, ".workmux-local", "completion.md")));
    const heartbeatNames = readdirSync(heartbeatDir).filter(name => name.endsWith(".json")).sort();
    assert.deepEqual(heartbeatNames, ["coder-round-1.json", "coder-round-2.json", "design-reconciler-final.json", "design-reconciler.json", "planner-a.json", "planner-b.json", "reviewer-0-round-1.json", "reviewer-0-round-2.json", "reviewer-1-round-1.json", "reviewer-1-round-2.json", "supervisor.json", "ux-designer-revision.json", "ux-designer.json"]);
    const supervisorHeartbeat = JSON.parse(readFileSync(join(heartbeatDir, "supervisor.json"), "utf8"));
    assert.equal(supervisorHeartbeat.state, "finished");
    assert.equal(supervisorHeartbeat.role, "supervisor");
    assert.equal(supervisorHeartbeat.run_id, interruptedRun);
    const coderHeartbeat = JSON.parse(readFileSync(join(heartbeatDir, "coder-round-2.json"), "utf8"));
    assert.equal(coderHeartbeat.state, "finished");
    assert.equal(coderHeartbeat.role, "coder");
    assert.equal(coderHeartbeat.assignment, "revise Write feature.txt · round 2");
    const reviewerHeartbeat = JSON.parse(readFileSync(join(heartbeatDir, "reviewer-1-round-1.json"), "utf8"));
    assert.equal(reviewerHeartbeat.role, "reviewer");
    assert.equal(reviewerHeartbeat.assignment, "review · round 1 · reviewer 2/2");
    for (const name of heartbeatNames) assert.doesNotMatch(readFileSync(join(heartbeatDir, name), "utf8"), /fixture-secret/);
    const database = JSON.parse(readFileSync(join(state_dir, "fixture-db.json"), "utf8"));
    assert.equal(database.rounds.length, 2);
    assert.equal(database.dispositions[0].disposition, "fixed");
    if (repairReview) {
      assert.equal(repairPrompts.length, 1);
      assert.match(repairPrompts[0], /Review round or coding retry budget exhausted/);
      assert.equal(database.repairs, 1);
      assert.equal(database.run.limits.max_review_rounds, 2);
    } else assert.equal(database.repairs, undefined);
    assert.equal(database.task.submitted_commits[0].commit_id, record.last_head);
    assert.equal(new Set(database.reviews.map((review: { reviewer: string }) => review.reviewer)).size, 2);
    // Reopening a completed run reads the durable handoff; no worker starts again.
    await featureCommand!("Write feature.txt", { cwd: repo, ui });
    const reopened = await tool!.execute("reopen-call", proposal, undefined, undefined, { cwd: repo, ui });
    assert.match(reopened.content[0].text, new RegExp(`${record.run_id}: done`));
    await messageEnd({ message: { role: "toolResult", toolName: "tesselate_feature_start", toolCallId: "reopen-call",
      isError: false, content: reopened.content, details: reopened.details } }, observer);
    assert.deepEqual(readTimeline().slice(beforeDelivery.length).map((entry: { channel?: string }) => entry.channel),
      ["agent_message", "tool_result"]); // Reopening a completed run is not another resume.
    assert.deepEqual(readLaunches(), launches);
    assert.equal(database.runCreateCount, 1);
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    if (previousRepo === undefined) delete process.env.FIXTURE_REPO; else process.env.FIXTURE_REPO = previousRepo;
    if (previousState === undefined) delete process.env.FIXTURE_STATE; else process.env.FIXTURE_STATE = previousState;
    if (previousCrash === undefined) delete process.env.FIXTURE_FAIL_AFTER_RUN_CREATE; else process.env.FIXTURE_FAIL_AFTER_RUN_CREATE = previousCrash;
    if (previousIssueCrash === undefined) delete process.env.FIXTURE_FAIL_AFTER_CODER_ISSUE; else process.env.FIXTURE_FAIL_AFTER_CODER_ISSUE = previousIssueCrash;
    if (previousCaptureCrash === undefined) delete process.env.FIXTURE_FAIL_AFTER_CAPTURE; else process.env.FIXTURE_FAIL_AFTER_CAPTURE = previousCaptureCrash;
    if (previousTracked === undefined) delete process.env.FIXTURE_TRACK_IGNORED; else process.env.FIXTURE_TRACK_IGNORED = previousTracked;
    if (previousTrailing === undefined) delete process.env.FIXTURE_TRAILING_REVIEW; else process.env.FIXTURE_TRAILING_REVIEW = previousTrailing;
    if (previousRetry === undefined) delete process.env.FIXTURE_RETRY_REVIEW; else process.env.FIXTURE_RETRY_REVIEW = previousRetry;
    if (previousLowBudget === undefined) delete process.env.FIXTURE_LOW_REVIEW_BUDGET; else process.env.FIXTURE_LOW_REVIEW_BUDGET = previousLowBudget;
    if (previousBadPlanner === undefined) delete process.env.FIXTURE_BAD_PLANNER; else process.env.FIXTURE_BAD_PLANNER = previousBadPlanner;
    rmSync(root, { recursive: true, force: true });
  }
}

// Real coordinator and Git; only the model subprocesses have deterministic fixture answers.
export async function runComparisonSmoke(binary: string, rejectA = false): Promise<void> {
  binary = resolve(binary);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tesselate-compare-")));
  const repo = join(root, "sample"), state_dir = join(root, "state"), bin = join(root, "bin");
  const env = { PATH: `${bin}:${process.env.PATH}`, TESSELATE_WORKSPACE_ROOT: root, FIXTURE_STATE: state_dir,
    FIXTURE_REJECT_CANDIDATE_A: rejectA ? "1" : "0" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    mkdirSync(bin); mkdirSync(state_dir);
    installWorker(bin);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "README.md"), "Original\n");
    writeFileSync(join(repo, ".gitignore"), ".workmux-local/\n");
    const presets = join(repo, ".tesselate.toml");
    const validation = "git diff --exit-code main HEAD -- README.md";
    writeFileSync(presets, `default_workflow = "standard"
[workflows.experiment]
candidates = 2
reviewers_per_candidate = 2
comparison_reviewers = 1
winner_approval = "human"

[validation]
command = "${rejectA ? "git status --short" : validation}"
`);
    git(repo, "add", ".");
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Base");
    const base = git(repo, "rev-parse", "HEAD");
    const cli = (...args: string[]) => execFileSync(binary, ["--state-dir", state_dir, ...args], { encoding: "utf8" });
    const { credential_file } = JSON.parse(cli("credential", "bootstrap", "--actor-name", "test-supervisor"));
    // Resuming after a failed validation now requires a driver decision. Issue a
    // driver credential and attach it before the resume, matching the CLI contract.
    const { credential_file: driver_credential_file } = JSON.parse(cli("--credential-file", credential_file,
      "credential", "issue", "--actor-name", "comparison-driver", "--role", "driver", "--idempotency-key", "comparison-driver"));
    const extPath = copyExtension(root);
    writeFileSync(join(root, "tesselate.config.json"), JSON.stringify({ binary, state_dir, workspace_root: root, supervisor_credential_file: credential_file, driver_credential_file }));
    // Load the copied installation so the extension reads this fixture's adjacent config.
    const ext = (await import(pathToFileURL(extPath).href)).default;
    const ui = {
      input: async (question: string) => {
        if (question.startsWith("Acceptance")) return "feature.txt is committed";
        if (question.startsWith("Constraints")) return "";
        throw new Error(`A configured build should not prompt for a command: ${question}`);
      },
      select: async (question: string, choices: string[]) => {
        if (question.startsWith("Use a local")) return "main";
        if (question.startsWith("What UI/UX")) return choices[rejectA ? 2 : 1];
        if (question.includes("Which candidate")) {
          assert.match(question, rejectA ? /Only candidate B passed/ : /Comparison recommends A: Fixture recommends A over B/);
          assert.equal(choices.some(choice => choice.startsWith("Integrate candidate A")), !rejectA);
          return choices[0]; // Leave both commits unintegrated until a later OMP session approves one.
        }
        if (choices.includes("main")) return "main";
        throw new Error(`Unexpected selection: ${question}`);
      },
      confirm: async (question: string) => {
        // The start request is its own approval; the only prompt here is the
        // deliberate conventional-commit waiver for non-conventional subjects.
        if (!/do not use conventional subjects/.test(question)) throw new Error(`Unexpected confirmation: ${question}`);
        return true;
      },
      notify: (message: string, level: string) => { if (level === "error") throw new Error(message); },
    };
    type Feature = (args: string, ctx: { cwd: string; ui: typeof ui }) => Promise<void>;
    type Start = (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }>;
    const delivered: string[] = [];
    let messageEnd!: OmpMessageEnd;
    const register = () => {
      let feature!: Feature, start!: Start, workflow!: Start;
      ext({
        zod: fixtureZod,
        on: (event: string, handler: OmpMessageEnd) => { if (event === "message_end") messageEnd = handler; },
        registerCommand: (_: string, definition: { handler: Feature }) => { feature = definition.handler; },
        registerTool: (definition: { name: string; execute: Start }) => {
          if (definition.name === "tesselate_feature_start") start = definition.execute;
          if (definition.name === "tesselate_feature_workflow") workflow = definition.execute;
        },
        sendUserMessage: (message: string) => {
          if (/selected workflow "experiment"/.test(message)) return;
          assert.match(message, /Tesselate run .*: (done|paused)/);
          delivered.push(message);
        },
      } as unknown as Parameters<typeof ext>[0]);
      return { feature, start, workflow };
    };
    const session = register();
    if (!rejectA) await session.feature("--workflow experiment Write feature.txt", { cwd: repo, ui });
    const result = await session.start("call", { goal: "Write feature.txt", acceptance_criteria: "feature.txt is committed",
      constraints: "", validation_command: "false", workflow: rejectA ? "experiment" : "standard",
      ...(rejectA ? { validation_override: validation } : {}) },
      undefined, undefined, { cwd: repo, ui });
    assert.match(result.content[0].text, /run ([0-9a-f-]+): comparing/);
    const runId = result.content[0].text.match(/run ([0-9a-f-]+): comparing/)![1];
    const handoff = join(state_dir, "omp-runs", runId, "record.json");
    const before = JSON.parse(readFileSync(handoff, "utf8"));
    assert.equal(git(before.integration_dir, "rev-parse", "HEAD"), base);
    const launchesPath = join(state_dir, "worker-launches.jsonl");
    const launches = readFileSync(launchesPath, "utf8");
    const workers = launches.trim().split("\n").map(line => JSON.parse(line));
    const coderA = workers.filter(worker => worker.role === "coder" && worker.slot === "a");
    const coderB = workers.filter(worker => worker.role === "coder" && worker.slot === "b");
    assert.equal(coderA.length, 2); // A alone needs a revision.
    assert.equal(coderB.length, 1);
    assert.equal(coderA[0].start, base);
    assert.equal(coderB[0].start, base);
    assert.notEqual(coderA[0].cwd, coderB[0].cwd);
    assert.equal(workers.filter(worker => worker.role === "comparison").length, rejectA ? 0 : 1);
    assert.ok(workers.filter(worker => worker.role !== "coder").every(worker => worker.readOnly));
    assert.ok(workers.every(worker => worker.role !== "UX designer"));
    if (rejectA) {
      assert.equal(before.plan.ux, undefined);
      assert.ok(workers.every(worker => worker.brief === undefined));
    } else {
      assert.deepEqual(before.plan.ux.states, ["Keep existing feedback"]);
      assert.ok(workers.filter(worker => ["coder", "reviewer", "comparison"].includes(worker.role))
        .every(worker => worker.brief === JSON.stringify(before.plan.ux)));
    }
    assert.match(cli("status"), /paused · nothing integrated/);
    writeFileSync(presets, '[validation]\ncommand = "false"\n'); // Resuming must validate integration with the approved command.
    // A failed validation resumes only through an attached driver decision.
    const resumedSession = register();
    const attached = await resumedSession.workflow("call", { action: "attach", run_id: runId, reason: "comparison fixture resume" },
      undefined, undefined, { cwd: repo, ui });
    assert.ok(!attached.isError, attached.content[0].text);
    const resumedTool = await resumedSession.workflow("call", { action: "resume", run_id: runId, retry: true, reason: "rerun the approved validation" },
      undefined, undefined, { cwd: repo, ui: {
        ...ui, input: async () => { throw new Error("Resume asked for a new spec"); },
        confirm: async (question: string) => {
          if (!/do not use conventional subjects/.test(question)) throw new Error(`Unexpected confirmation: ${question}`);
          return true;
        },
        select: async (_question, choices) => choices.find(choice => choice.startsWith("Integrate candidate B"))!,
      } });
    assert.ok(!resumedTool.isError, resumedTool.content[0].text);
    // A completed tool result is delivered to the driving session; the run finished
    // inside the workflow tool, so there is no separate agent message to echo back.
    await messageEnd({ message: { role: "toolResult", toolName: "tesselate_feature_workflow", toolCallId: "comparison-resume",
      content: resumedTool.content, isError: false, details: resumedTool.details } },
      { cwd: repo, ui, sessionManager: { getSessionId: () => "comparison-driving-session" } });
    const after = JSON.parse(readFileSync(handoff, "utf8"));
    assert.equal(after.phase, "done");
    assert.equal(git(after.integration_dir, "rev-parse", "HEAD"), before.comparison.lanes[1].last_head);
    assert.equal(git(repo, "rev-parse", "main"), base);
    assert.equal(readFileSync(launchesPath, "utf8"), launches);
    const runs = JSON.parse(cli("--credential-file", credential_file, "call", "tesselate.v1.runs.list",
      "--params", JSON.stringify({ project_id: after.project_id, page: { limit: 20, after: null } })).trim());
    const completed = runs.items.find((run: { id: string }) => run.id === runId);
    assert.equal(completed.status, "completed");
    assert.equal(completed.comparison.winner.task_id, before.comparison.lanes[1].task_id);
    assert.deepEqual(completed.reviewed_commits.map((commit: { commit_id: string }) => commit.commit_id), [before.comparison.lanes[1].last_head]);
    const timeline = JSON.parse(cli("--credential-file", credential_file, "call", "tesselate.v1.timeline.read",
      "--params", JSON.stringify({ scope: { run_id: runId }, page: { limit: 500, after: null } }))).items;
    const starts = timeline.filter((event: { event_type: string }) => event.event_type === "worker.attempt_started");
    const finishes = timeline.filter((event: { event_type: string }) => event.event_type === "worker.attempt_finished");
    assert.equal(starts.length, workers.length);
    assert.equal(finishes.length, workers.length);
    for (const start of starts) {
      const finish = finishes.find((event: { payload: { attempt_id: string } }) => event.payload.attempt_id === start.payload.attempt_id);
      assert.equal(finish.payload.worker, start.payload.worker);
      assert.ok(finish.sequence > start.sequence);
    }
    const resumed = timeline.find((event: { event_type: string }) => event.event_type === "run.resumed");
    const completedEvent = timeline.find((event: { event_type: string }) => event.event_type === "run.completed");
    const delivery = timeline.find((event: { event_type: string }) => event.event_type === "notification.delivered");
    assert.equal(resumed.payload.phase, "comparing");
    // The resume ran inside the workflow tool, so completion is delivered through
    // that tool result rather than a separate agent message.
    assert.deepEqual(delivery.payload, { kind: "completion", target: "driving_omp", channel: "tool_result",
      omp_session_id: "comparison-driving-session" });
    assert.ok(resumed.sequence < completedEvent.sequence && completedEvent.sequence < delivery.sequence);
    const status = cli("status");
    assert.match(status, /complete · selected B/);
    if (!rejectA) assert.match(status, /comparison\s+compare candidates A and B/);
    console.log(status.trimEnd());
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}

export async function runWorkflowSmoke(binary: string): Promise<void> {
  binary = resolve(binary);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tesselate-workflow-")));
  const repo = join(root, "sample"), state_dir = join(root, "state"), bin = join(root, "bin");
  const env = { PATH: `${bin}:${process.env.PATH}`, TESSELATE_WORKSPACE_ROOT: root, FIXTURE_STATE: state_dir, FIXTURE_CUSTOM_WORKFLOW: "1" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    mkdirSync(bin); mkdirSync(state_dir);
    installWorker(bin);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "README.md"), "Original\n");
    writeFileSync(join(repo, ".gitignore"), ".workmux-local/\n");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Base");
    const cli = (...args: string[]) => execFileSync(binary, ["--state-dir", state_dir, ...args], { encoding: "utf8" });
    const { credential_file } = JSON.parse(cli("credential", "bootstrap", "--actor-name", "test-supervisor"));
    const call = (method: string, params: unknown) => JSON.parse(cli("--credential-file", credential_file, "call", method, "--params", JSON.stringify(params)));
    const extPath = copyExtension(root);
    // Driver-owned graph decisions require an attached driver before the graph runs.
    const { credential_file: driver_credential_file } = JSON.parse(cli("--credential-file", credential_file,
      "credential", "issue", "--actor-name", "workflow-driver", "--role", "driver", "--idempotency-key", "workflow-driver"));
    writeFileSync(join(root, "tesselate.config.json"), JSON.stringify({ binary, state_dir, workspace_root: root, supervisor_credential_file: credential_file, driver_credential_file }));
    // Load the copied installation so the extension reads this fixture's adjacent config.
    const ext = (await import(pathToFileURL(extPath).href)).default;
    const register = () => {
      const tools = new Map<string, FeatureTool>();
      ext({
        zod: fixtureZod,
        on: () => {},
        registerCommand: () => {},
        registerTool: ({ name, execute }: { name: string; execute: FeatureTool }) => { tools.set(name, execute); },
        sendUserMessage: () => {},
      } as unknown as Parameters<typeof ext>[0]);
      return tools;
    };
    const validation = "git show HEAD:feature.txt";
    const ui = {
      input: async (question: string) => { throw new Error(`Unexpected input: ${question}`); },
      select: async (question: string, choices: string[]) => {
        if (choices.includes("main")) return "main";
        if (question.startsWith("What UI/UX")) return choices.find(choice => choice.startsWith("No UX stage"));
        throw new Error(`Unexpected selection: ${question}`);
      },
      confirm: async (question: string) => {
        if (question.startsWith("Start Tesselate feature")) assert.ok(question.includes(validation), question);
        return true;
      },
      notify: (message: string, level: string) => { if (level === "error") throw new Error(message); },
    };
    const ctx = { cwd: repo, ui };
    const start = register().get("tesselate_feature_start");
    assert.ok(start);
    const manage = register().get("tesselate_feature_workflow");
    assert.ok(manage);
    const seed = { format: 1, nodes: [
      { id: "scout", kind: "advisory", role: "Contract scout", brief: "Read the contract" },
      { id: "check", kind: "advisory", role: "Compatibility scout", brief: "Inspect current behavior" },
      { id: "plan", kind: "choose", role: "Select an approach", brief: "Pick the evidence to use", owner: "driver",
        alternatives: ["scout", "check"] },
    ] };
    const saved = await manage("save-seed", { action: "save", name: "feature-scout", workflow_graph: JSON.stringify(seed) },
      undefined, undefined, ctx);
    assert.match(saved.content[0].text, /Published feature-scout@1/);
    git(repo, "add", ".tesselate");
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Publish template");
    const base = git(repo, "rev-parse", "main");
    const initial = await start("graph-start", {
      goal: "Write feature.txt", acceptance_criteria: "feature.txt is committed", constraints: "", validation_command: validation,
      workflow: "feature-scout@1",
    }, undefined, undefined, ctx);
    const initialText = initial.content.map(item => item.text).join("\n");
    assert.ok(!initial.isError, initialText);
    assert.match(initialText, /Use feature\.txt as the acceptance artifact\./);
    const runId = initialText.match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i)?.[0];
    assert.ok(runId, initialText);

    const runDir = join(state_dir, "omp-runs", runId);
    const recordPath = join(runDir, "record.json");
    const launchesPath = join(state_dir, "worker-launches.jsonl");
    const before = JSON.parse(readFileSync(recordPath, "utf8"));
    assert.notEqual(before.phase, "done");
    assert.equal(git(before.integration_dir, "rev-parse", "HEAD"), base);
    assert.equal(before.graph.source, "feature-scout@1");
    const advisors = readFileSync(launchesPath, "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.equal(advisors.length, 2);
    assert.ok(advisors.every(worker => worker.role === "advisory" && worker.readOnly === true));

    const revision = { format: 1, nodes: [
      { id: "new-survey", kind: "advisory", role: "New scout", brief: "Survey all acceptance checks" },
    ] };
    const revise = { action: "revise", name: "feature-scout", reference: "feature-scout@1", workflow_graph: JSON.stringify(revision) };
    const latest = await manage("publish-revision", revise, undefined, undefined, ctx);
    assert.match(latest.content[0].text, /Published feature-scout@2/);
    const stale = await manage("stale-revision", revise, undefined, undefined, ctx);
    assert.ok(stale.isError);
    assert.match(stale.content[0].text, /not the latest revision/);
    const inspect = await manage("inspect-latest", { action: "inspect", reference: "feature-scout" }, undefined, undefined, ctx);
    const resolved = JSON.parse(inspect.content[0].text);
    assert.equal(resolved.source, "feature-scout@2");
    assert.equal(resolved.graph.nodes[0].id, "new-survey");

    // A new driving extension instance must attach as the driver and continue the same durable run.
    const continueGraph = register().get("tesselate_feature_workflow");
    assert.ok(continueGraph);
    const attached = await continueGraph("graph-attach", { action: "attach", run_id: runId, reason: "continue the graph fixture" },
      undefined, undefined, ctx);
    assert.ok(!attached.isError, attached.content[0].text);
    const chosen = await continueGraph("graph-choice", {
      action: "continue", run_id: runId, decision: "scout", reason: "Use the direct contract inspection.",
    }, undefined, undefined, ctx);
    assert.ok(!chosen.isError, chosen.content[0].text);
    const assignments = [
      { id: "build", kind: "code", role: "Implementer", brief: "Write feature.txt", after: ["plan"] },
      { id: "notes", kind: "code", role: "Notes implementer", brief: "Write notes.txt", after: ["plan"] },
      { id: "integrate", kind: "code", role: "Integrator", brief: "Combine the two contributions", combine: ["build", "notes"] },
    ];
    assert.match(chosen.content[0].text, /waiting for the next driver batch/);
    const continued = await continueGraph("graph-continue", {
      action: "continue", run_id: runId,
      workflow_graph: JSON.stringify({ format: 1, nodes: assignments.flatMap(code => [code,
        { id: `${code.id}-correctness`, kind: "review", role: "Correctness reviewer", brief: "Check behavior", subject: code.id },
        { id: `${code.id}-compatibility`, kind: "review", role: "Compatibility reviewer", brief: "Check contracts", subject: code.id },
      ]), output: "integrate" }),
    }, undefined, undefined, ctx);
    assert.ok(!continued.isError, continued.content.map(item => item.text).join("\n"));
    const after = JSON.parse(readFileSync(recordPath, "utf8"));
    assert.equal(after.phase, "done");
    assert.equal(after.validation_passed, true);
    assert.notEqual(after.branch, "main");
    const head = git(repo, "rev-parse", `refs/heads/${after.branch}`);
    assert.notEqual(head, base);
    assert.equal(git(after.integration_dir, "rev-parse", "HEAD"), head);
    assert.equal(git(repo, "show", `${head}:notes.txt`), "implemented in task worktree");
    for (const id of ["build", "notes"]) git(repo, "merge-base", "--is-ancestor", after.graph.results[id].commit, head);
    assert.equal(git(repo, "show", `${head}:feature.txt`), "implemented in task worktree");
    assert.equal(git(repo, "rev-parse", "main"), base);
    assert.equal(existsSync(join(repo, "feature.txt")), false);
    const workers = readFileSync(launchesPath, "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(workers.map(({ role }) => role).sort(),
      ["advisory", "advisory", "coder", "coder", "coder", "reviewer", "reviewer", "reviewer", "reviewer", "reviewer", "reviewer"]);

    const runs = call("tesselate.v1.runs.list", { project_id: after.project_id, page: { limit: 20, after: null } });
    const completed = runs.items.find((run: { id: string }) => run.id === runId);
    assert.equal(completed?.status, "completed");
    assert.deepEqual(new Set(completed.reviewed_commits.map(({ commit_id }: { commit_id: string }) => commit_id)),
      new Set([after.graph.results.build.commit, after.graph.results.notes.commit, head, git(repo, "rev-parse", `${head}^1`)]));
    const timeline = call("tesselate.v1.timeline.read", { scope: { run_id: runId }, page: { limit: 500, after: null } }).items;
    const reviews = timeline.filter((event: { event_type: string }) => event.event_type === "review.submitted");
    assert.deepEqual(reviews.map((event: { payload: { passed: boolean } }) => event.payload.passed), Array(6).fill(true));
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}

type CaseObservation = {
  point: "final";
  workflow_state: string | null;
  fixture?: string;
  [key: string]: unknown;
};

type RecoveryObservation = {
  point: "before_scoped_review" | "after_first_transport_failure" | "before_receipt_replay" | "before_second_resume" | "final";
  recovery_outcome?: "stopped" | "admitted";
  transport_blocker?: string;
  first_output_tokens?: number;
  first_finish_reason?: string | null;
  scripted_retry_authorizations?: number;
  clarified_unverified_checks?: number | null;
  workflow_state: string | null;
  coding_attempts: number;
  coder_launches: number;
  full_reviewer_launches: number;
  review_rounds: number;
  admitted_verdicts: number;
  correction_calls_reserved: number;
  mock_provider_calls: number | null;
  conflicting_reviewer_verdicts: number | null;
};

function recoveryCounts(stateDir: string, call: (op: string, params: unknown) => any, runId: string, taskId: string) {
  const review = evidence.readReviewEvidence(stateDir, call, runId, taskId);
  assert.ok(review.task, "Recovery report requires the recorded task");
  const state = review.ledger;
  return {
    coding_attempts: review.task.attempts,
    coder_launches: evidence.coderLaunches(review.launches).length,
    full_reviewer_launches: evidence.reviewerLaunches(review.launches).length,
    review_rounds: review.rounds.length,
    admitted_verdicts: review.verdicts.length,
    correction_calls_reserved: (state.review_corrections ?? []).flatMap(plan => plan.turns).length,
    scripted_retry_authorizations: (state.review_corrections ?? []).filter(plan => plan.retry?.authorized_at).length,
    verdicts: review.verdicts,
  };
}

export async function runReasoningSmoke(binary: string, capacity = 2, missingAck = false, detached = false, escalate = false, transition?: "timeout-handoff" | "oracle-defect-revision" | "oracle-correct" | "oracle-missed-defect" | "oracle-validation-blocks" | "probe-assertion" | "probe-build-failure" | "probe-always-passes" | "verdict-feedback" | "verdict-unrepairable" | "verdict-truncated" | "verdict-legacy-cap" | "verdict-rate-limited" | "verdict-unknown-transport" | "scoped-recheck" | "response-recovery" | "response-auto" | "response-bound" | "delegated-policy" | "phase" | "adopt" | "timeout" | "final-only" | "retrieval" | "retrieval-notes" | "retrieval-repeat" | "correction-dispatch" | "crash-correction-dispatch" | "crash-brief-pin" | "soft" | "crash-ack" | "crash-apply" | "crash-review" | "crash-reserve" | "crash-final-ack" | "crash-disposition" | "crash-validation" | "crash-complete" | "clarification" | "adopt-decline" | "adopt-verification" | "global-stop" | "crash-reservation-commit" | "crash-launch-commit" | "crash-terminal-projection" | "new-regression" | "cross-round" | "two-corrections" | "alternative" | "crash-validation-live" | "crash-terminal-failure" | "review-policy" | "alternative-groups" | "crash-validation-reservation" | "launcher-recovery" | "public-status" | "fixture-repair" | "fixture-ambiguity" | "happy-path" | "stock-guidance" | "stock-cancel" | "stock-narrow-retry" | "stock-squad" | "stock-mismatched-ack" | "stock-unknown" | "checkpoint-recovery" | "shared-regression" | "shared-regression-crash" | "shared-regression-partial" | "shared-regression-legacy" | "driver-repair" | "readiness-reassessment" | "default-worker-deadline" | "resume-reconciliation" | "resume-pending-checkpoints" | "resume-auto-recovery" | "resume-malformed-recovery" | "resume-malformed-bound" | "movers-checkpoint-overflow", observeRecovery?: (observation: RecoveryObservation | CaseObservation) => void,
comparison?: { modulesDir: string; expect?: string }): Promise<void> {
  binary = resolve(binary);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tesselate-reasoning-")));
  const repo = join(root, "sample"), state_dir = join(root, "state"), bin = join(root, "bin");
  const verdictFeedback = Boolean(transition?.startsWith("verdict-"));
  const transportFailure = transition === "verdict-truncated" || transition === "verdict-legacy-cap" || transition === "verdict-rate-limited" || transition === "verdict-unknown-transport";
  const moversOverflow = transition === "movers-checkpoint-overflow";
  const reviewerMinimum = moversOverflow || transition === "review-policy" || verdictFeedback ? 3 : 2;
  const sharedRegression = ["shared-regression","shared-regression-crash","shared-regression-partial","shared-regression-legacy","driver-repair","checkpoint-recovery"].includes(transition!);
  const defaultWorkerDeadline = transition === "default-worker-deadline";
  const responseRecovery = ["response-recovery", "response-auto", "response-bound"].includes(transition!);
  const regressionCase = transition?.startsWith("probe-") ? transition : "";
  const oracleCase = transition?.startsWith("oracle-") ? transition : "";
  const report = (evidence: Record<string, unknown> & { workflow_state: string | null }) =>
    observeRecovery?.({ point: "final", ...evidence } as CaseObservation);
  const env = { FIXTURE_ORACLE_CASE: oracleCase, FIXTURE_REGRESSION_CASE: regressionCase, FIXTURE_REVIEW_MUTATION: verdictFeedback ? transition === "verdict-unrepairable" ? "pass-with-findings" : "pass-with-unverified" : "", FIXTURE_RESPONSE_CORRECTION: responseRecovery ? "1" : "0", FIXTURE_DELEGATED_POLICY:transition==="delegated-policy"?"1":"0", FIXTURE_RECOVERY_ALWAYS_MALFORMED:transition==="resume-malformed-bound"?"1":"0", FIXTURE_RECOVERY_MALFORMED:["resume-malformed-recovery","resume-malformed-bound"].includes(transition!)?"1":"0", FIXTURE_LOOSE_RECOVERY:["resume-auto-recovery","resume-malformed-recovery","resume-malformed-bound"].includes(transition!)?"1":"0", FIXTURE_RESUME_RECONCILIATION:["resume-reconciliation","resume-pending-checkpoints","resume-auto-recovery","resume-malformed-recovery","resume-malformed-bound"].includes(transition!)?"1":"0", FIXTURE_SHARED_REGRESSION:sharedRegression?"1":"0", FIXTURE_PARTIAL_RECONCILIATION:transition==="shared-regression-partial"?"1":"0", FIXTURE_CANCEL:["stock-cancel","stock-narrow-retry"].includes(transition!)?"1":"0", FIXTURE_BAD_ACK:transition==="stock-mismatched-ack"?"1":"0", FIXTURE_HAPPY_PATH: ["delegated-policy","happy-path","readiness-reassessment","default-worker-deadline"].includes(transition!) ? "1" : "0", FIXTURE_FIXTURE_REPAIR: ["fixture-repair","fixture-ambiguity"].includes(transition!) ? "1" : "0", FIXTURE_FIXTURE_AMBIGUITY: transition === "fixture-ambiguity" ? "1" : "0", FIXTURE_MOVERS_OVERFLOW: moversOverflow ? "1" : "0", FIXTURE_LARGE_ADVISORY: moversOverflow ? "1" : "0", FIXTURE_MULTI_GROUP: (sharedRegression || moversOverflow || ["alternative-groups","correction-dispatch","crash-correction-dispatch","crash-brief-pin"].includes(transition!)) ? "1" : "0", FIXTURE_CORRECTION_DISPATCH: ["correction-dispatch","crash-correction-dispatch","crash-brief-pin"].includes(transition!) ? "1" : "0", TESSELATE_WORKER:"0", PATH: `${bin}:${process.env.PATH}`, TESSELATE_WORKSPACE_ROOT: root, FIXTURE_STATE: state_dir, FIXTURE_CUSTOM_WORKFLOW: "1", FIXTURE_SUPERVISION: "1", FIXTURE_SUPERVISION_CORRECTION: (oracleCase || ["delegated-policy","happy-path","readiness-reassessment","default-worker-deadline","timeout-handoff"].includes(transition!)) ? "0" : "1", FIXTURE_MISSING_ACK: missingAck ? "1" : "0", FIXTURE_VALIDATION_STALL:transition==="crash-validation-live"?"1":"0", FIXTURE_RETRY_REVIEW:transition==="crash-terminal-failure"?"1":"0", FIXTURE_NEW_REGRESSION:(oracleCase === "oracle-defect-revision" || regressionCase || sharedRegression || moversOverflow || ["new-regression","cross-round","two-corrections"].includes(transition!))?"1":"0", FIXTURE_MULTI_DEFECT:["cross-round","two-corrections"].includes(transition!)?"1":"0", FIXTURE_HOLD_A:transition==="two-corrections"?"1":"0", FIXTURE_CLARIFICATION:transition==="clarification"?"1":"0", FIXTURE_SOFT:transition==="soft"?"1":"0", FIXTURE_CODER_HANDOFF:transition==="timeout-handoff"?"1":"0", FIXTURE_PARTIAL_REVIEW:transition==="timeout-handoff"?"1":"0", FIXTURE_REASONING_RETRIEVAL:["retrieval","retrieval-notes","retrieval-repeat"].includes(transition!)? "1":"0", FIXTURE_RETRIEVAL_NOTES:transition==="retrieval-notes"?"1":"0", FIXTURE_RETRIEVAL_REPEAT:transition==="retrieval-repeat"?"1":"0", FIXTURE_FINAL_ONLY:transition==="final-only"?"1":"0", FIXTURE_TIMEOUT:["timeout","delegated-policy","timeout-handoff"].includes(transition!)?"1":"0", FIXTURE_ESCALATE: escalate ? "1" : "0", ...(detached ? { FREEHAND_HOME: join(root, "freehand-home") } : {}) };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    mkdirSync(bin); mkdirSync(state_dir);
    installWorker(bin);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "README.md"), "Original\n");
    writeFileSync(join(repo,"verify-feature.cjs"),(sharedRegression || ["new-regression","cross-round","two-corrections","alternative","alternative-groups"].includes(transition!))?"require('node:fs').readFileSync('feature.txt','utf8');\n":"require('node:assert/strict').match(require('node:fs').readFileSync('feature.txt','utf8'),/feature.txt is committed/);\n");
    if (["fixture-repair","fixture-ambiguity"].includes(transition!)) writeFileSync(join(repo,"verify-feature.cjs"),"require('node:assert/strict').match(require('node:fs').readFileSync('feature.txt','utf8'),/FEATURE.TXT IS COMMITTED/);\n");
    if(["crash-validation-live","crash-validation-reservation"].includes(transition!)) {
      writeFileSync(join(repo,"verify-feature.cjs"),readFileSync(join(repo,"verify-feature.cjs"),"utf8")+`
if(require('node:path').basename(process.cwd())==='integration') {
 const fs=require('node:fs'),path=require('node:path'),events=path.join(process.env.FIXTURE_STATE,'validation-events.jsonl');
 fs.appendFileSync(events,JSON.stringify({kind:'start',pid:process.pid,at:Date.now()})+'\\n');
 process.on('SIGTERM',()=>fs.appendFileSync(events,JSON.stringify({kind:'term',pid:process.pid,at:Date.now()})+'\\n'));
 if(process.env.FIXTURE_VALIDATION_STALL==='1') setInterval(()=>{},1000);
}
`);
    }
    if (oracleCase) {
      const boundary = oracleCase === "oracle-validation-blocks" ? "assert.equal(isAllowedWeight(10), true);" : "";
      writeFileSync(join(repo,"verify-feature.cjs"), `const assert = require('node:assert/strict');
const {isAllowedWeight} = require('./shipping.cjs');
assert.equal(isAllowedWeight(9), true);
assert.equal(isAllowedWeight(11), false);
${boundary}\n`);
    }
    writeFileSync(join(repo, ".gitignore"), ".workmux-local/\n");
    git(repo, "add", "."); git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Base");
    const cli = (...args: string[]) => execFileSync(binary, ["--state-dir", state_dir, ...args], { encoding: "utf8" });
    const { credential_file } = JSON.parse(cli("credential", "bootstrap", "--actor-name", "test-supervisor"));
    const projectConfig = join(root, "fixture-project.toml");
    writeFileSync(projectConfig, `name = "reasoning-fixture"
artifact_dir = ${JSON.stringify(join(root, "artifacts"))}
[[repositories]]
id = "main"
path = ${JSON.stringify(repo)}
[workflow]
max_duration_hours = ${defaultWorkerDeadline ? 3 : 1}
max_concurrent_assignments = ${capacity}
max_task_retries = 2
max_review_rounds = 3
[review]
min_independent_reviewers = ${reviewerMinimum}
`);
    cli("--credential-file", credential_file, "project", "register", "--config", projectConfig, "--idempotency-key", "fixture-project");
    const ensured = JSON.parse(cli("--credential-file", credential_file, "project", "ensure", "--repo", repo));
    const modulesDir = comparison?.modulesDir ?? here;
    const ext = requireHooks(await import(pathToFileURL(copyExtension(root, modulesDir)).href), modulesDir);
    const config: Config = { binary, state_dir, workspace_root: root, supervisor_credential_file: credential_file };
    const graph = { format: 1, nodes: [
      { id: "scout", kind: "advisory", role: "Contract scout", brief: "Read the contract" },
      { id: "build", kind: "code", role: "Implementer", brief: "Write feature.txt", after: ["scout"] },
      { id: "review-one", kind: "review", role: "Behavior reviewer", brief: "Check behavior", subject: "build" },
      { id: "review-two", kind: "review", role: "Contract reviewer", brief: "Check acceptance", subject: "build" },
    ], output: "build" };
    if (transition === "launcher-recovery") delete (graph as {output?:string}).output;
    if (reviewerMinimum === 3) graph.nodes.push({ id: "review-three", kind: "review", role: "Recovery reviewer", brief: "Check recovery", subject: "build" });
    if(["retrieval","retrieval-notes","retrieval-repeat"].includes(transition!)) graph.nodes.splice(1,0,{id:"check",kind:"advisory",role:"Compatibility scout",brief:"Inspect current behavior"});
    const spec = { goal: "Write feature.txt", acceptance_criteria: "feature.txt is committed", constraints: "No shared services", base_branch: "main", validation_command: "node verify-feature.cjs", supervision: { enabled: true, max_checkpoint_seconds: 20, max_review_seconds: 20, ...(defaultWorkerDeadline ? {review_soft_seconds:15} : {max_worker_seconds: ["crash-validation-live","crash-validation-reservation"].includes(transition!)?3:20}) } };
    const ui = { input: async () => { throw Error("Unexpected input"); }, select: async (_: string, choices: string[]) => choices.includes("main") ? "main" : choices[0], confirm: async () => true, notify: () => {} };
    if (responseRecovery || verdictFeedback || moversOverflow) {
        config.harness = "freehand";
        installLauncher(bin);
    }
    if (verdictFeedback) {
      const repairable = transition !== "verdict-unrepairable";
      ext.setFaultInjectorForTests(point => { if (point === "before-automatic-response-correction") throw new Error("Fixture stopped before feedback dispatch"); });
      await assert.rejects(ext.startFeature(config, repo, spec, ui, undefined, {graph}), repairable ? /Fixture stopped before feedback dispatch/ : /pass_with_findings/);
      const id = readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const load = () => ext.workflowRecord(config, repo, id);
      const lane = load().graph.lanes.build;
      const call = (op: string, params: unknown) => JSON.parse(cli("--credential-file",credential_file,"call",
        `tesselate.v1.${op}`,"--params",JSON.stringify(params)));
      const page = { limit: 100, after: null };
      const reviews = () => call("reviews.list", { task_id: lane.task_id, page }).items;
      const task = () => call("tasks.list", { run_id: id, page }).items.find(item => item.id === lane.task_id);
      const before = task();
      const originalVerdicts = reviews();
      assert.equal(originalVerdicts.length, 2);
      config.driver_credential_file = JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","driver",
        "--actor-name","feedback-driver","--idempotency-key","feedback-driver")).credential_file;
      await ext.attachDriver(config,load(),"Exercise submission feedback");
      const pending = await ext.workflowStatus(config,repo,id);
      const rejected = pending.submission_feedback.find(item => item.status === "rejected");
      assert.equal(pending.submission_feedback.filter(item => item.status === "accepted").length, 2);
      assert.ok(pending.submission_feedback.filter(item => item.status === "accepted").every(item => originalVerdicts.some(v => v.id === item.receipt_id && v.passed === false)));
      assert.match(pending.status.blocked.object, repairable ? /3 unverified checks/ : /cannot contain findings/);
      if (!repairable) {
        assert.equal(rejected.remedy, undefined);
        assert.ok(!pending.response_corrections?.preview_candidates.length);
        assert.deepEqual(pending.status.remedies, []);
        if (observeRecovery) {
          const { verdicts, ...counts } = recoveryCounts(state_dir, call, id, lane.task_id);
          const conflictingVerdicts = verdicts.filter(verdict => verdict.reviewer === lane.reviewer_actor_ids[2]);
          observeRecovery({ point: "final", workflow_state: pending.state, ...counts,
            mock_provider_calls: null, conflicting_reviewer_verdicts: conflictingVerdicts.length });
          assert.equal(pending.state, "stopped");
          assert.deepEqual(verdicts, originalVerdicts, "reporting the refusal does not admit a verdict");
          assert.equal(conflictingVerdicts.length, 0);
          assert.equal(counts.correction_calls_reserved, 0);
        }
        return;
      }
      assert.equal(rejected.remedy, "preview");
      assert.equal(rejected.issue.path, "/passed");
      const reason = "Clarify the original reviewer verdict";
      const attempt_ids = [rejected.attempt_id];
      const preview = await ext.driverRepair(config,load(),{reason,response_recovery:{mode:"preview",attempt_ids}});
      assert.equal(preview.attempts[0].unverified_count, 3);
      await ext.driverRepair(config,load(),{reason,response_recovery:{mode:"apply",attempt_ids,preview_hash:preview.preview_hash}});
      const savedEnv = { TESSELATE_CORRECTION_URL: process.env.TESSELATE_CORRECTION_URL, TESSELATE_CORRECTION_MODEL: process.env.TESSELATE_CORRECTION_MODEL };
      const calls: any[] = [];
      const server = createServer(async (req,res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        calls.push(body);
        if (calls.length === 1 && transportFailure) {
          if (transition === "verdict-rate-limited") { res.writeHead(429).end(); return; }
          res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({
            model: transition === "verdict-unknown-transport" ? "wrong-model" : body.model,
            choices: [{ finish_reason:"length", message:{content:null} }], usage: {completion_tokens:body.max_tokens},
          }));
          return;
        }
        const patch = calls.length === 1 ? { passed: true } : { passed: false };
        res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({ model:body.model,
          choices:[{ finish_reason:"stop",message:{content:JSON.stringify(patch)} }],
          usage: { completion_tokens: transportFailure && transition !== "verdict-rate-limited" ? 600 : 20 },
        }));
      });
      await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
      try {
        process.env.TESSELATE_CORRECTION_MODEL="fixture-review-model";
        process.env.TESSELATE_CORRECTION_URL=`http://127.0.0.1:${server.address().port}/v1/chat/completions`;
        const firstReceipt = join(state_dir, "omp-runs", id, `response-correction-${rejected.attempt_id}-1.json`);
        const legacyCap = transition === "verdict-legacy-cap";
        const observeMovers = (point: RecoveryObservation["point"], workflow_state: string | null,
          recovery_outcome?: RecoveryObservation["recovery_outcome"], transport_blocker?: string) => {
          if (!legacyCap || !observeRecovery) return;
          const { verdicts, ...counts } = recoveryCounts(state_dir, call, id, lane.task_id);
          const matching = verdicts.filter(verdict => verdict.reviewer === lane.reviewer_actor_ids[2]);
          const first = JSON.parse(readFileSync(firstReceipt, "utf8"));
          assert.equal(first.result.code, "transport_failed");
          const observation = { point, workflow_state, recovery_outcome, transport_blocker, ...counts,
            mock_provider_calls: calls.length, conflicting_reviewer_verdicts: matching.length,
            first_output_tokens: first.usage.output_tokens, first_finish_reason: first.provider?.finish_reason ?? null,
            clarified_unverified_checks: matching[0]?.unverified.length ?? null };
          observeRecovery(observation);
          return observation;
        };
        let previousTurn: unknown;
        let transportBlocker: string | null = null;
        let firstTurnPreserved = false;
        let beforeReplay: RecoveryObservation | undefined;
        if (transportFailure) {
          ext.setFaultInjectorForTests(point => {
            if (point === "after-response-correction-receipt" && legacyCap) {
              const { provider, ...historicalReceipt } = JSON.parse(readFileSync(firstReceipt, "utf8"));
              if (provider) {
                assert.equal(provider.finish_reason, "length");
                writeFileSync(firstReceipt, JSON.stringify(historicalReceipt));
              }
            }
          });
          const blocker = transition === "verdict-truncated" ? "correction_output_truncated"
            : transition === "verdict-rate-limited" ? "correction_rate_limited" : "correction_transport_failed";
          transportBlocker = blocker;
          await assert.rejects(ext.resumeRecord(config,load(),ui), new RegExp(blocker));
          assert.equal(calls.length, 1);
          assert.equal(reviews().length, 2);
          const stopped = await ext.workflowStatus(config,repo,id);
          assert.equal(stopped.response_corrections.plans[0].blocked, blocker);
          previousTurn = call("supervision.snapshot",{run_id:id}).review_corrections[0].turns[0];
          const candidate = stopped.response_corrections.retry_candidates?.[0];
          if (legacyCap) {
            const plan = stopped.response_corrections.plans[0];
            assert.equal(stopped.state, "stopped");
            assert.equal(plan.blocked, "correction_transport_failed");
            assert.equal(plan.turns.length, 1);
            assert.equal(plan.turns[0].usage.output_tokens, calls[0].max_tokens);
            assert.equal(plan.turns[0].provider, undefined);
            observeMovers("after_first_transport_failure", stopped.state, undefined, plan.blocked);
            if (comparison?.expect === "stopped") {
              assert.equal(candidate, undefined, "baseline must not offer a retry");
              const originalReceipt = readFileSync(firstReceipt, "utf8");
              await assert.rejects(ext.resumeRecord(config, load(), ui), /correction_transport_failed/);
              assert.equal(calls.length, 1);
              assert.deepEqual(reviews(), originalVerdicts);
              assert.deepEqual(task().submitted_commits, before.submitted_commits);
              assert.equal(task().attempts, before.attempts);
              assert.equal(call("reviews.rounds.list", { task_id: lane.task_id, page }).items.length, 1);
              assert.equal(readFileSync(firstReceipt, "utf8"), originalReceipt);
              const final = await ext.workflowStatus(config, repo, id);
              observeMovers("final", final.state, "stopped", plan.blocked);
              assert.equal(final.state, "stopped");
              return;
            }
          }
          if (transition === "verdict-unknown-transport") {
            assert.equal(candidate, undefined);
            await assert.rejects(ext.driverRepair(config,load(),{reason,response_recovery:{mode:"preview",attempt_ids,retry:{output_tokens:1024}}}), /no retryable transport diagnosis/);
            assert.equal(calls.length, 1);
            return;
          }
          assert.equal(candidate.cause, transition === "verdict-legacy-cap" ? "suspected_output_truncation"
            : transition === "verdict-rate-limited" ? "rate_limited" : "output_truncated");
          assert.equal(candidate.ordinal, 2);
          const provider = stopped.response_corrections.plans[0].turns[0].provider;
          if (transition === "verdict-truncated") assert.deepEqual(provider, {http_status:200,finish_reason:"length"});
          if (transition === "verdict-rate-limited") assert.deepEqual(provider, {http_status:429,finish_reason:null});
          if (transition === "verdict-legacy-cap") assert.equal(provider, undefined);
          const retry = {output_tokens: transition === "verdict-rate-limited" ? 512 : 1024};
          if (transition !== "verdict-truncated") {
            await assert.rejects(ext.driverRepair(config,load(),{reason,response_recovery:{mode:"preview",attempt_ids,retry:{output_tokens:transition === "verdict-rate-limited" ? 1024 : 512}}}), /retry output cap/);
          }
          const readOnly = await ext.driverRepair(config,load(),{reason,response_recovery:{mode:"preview",attempt_ids,retry}});
          const apply = {mode:"apply",attempt_ids,retry,preview_hash:readOnly.preview_hash};
          assert.equal(readOnly.attempts[0].retry.cause, candidate.cause);
          assert.equal(readOnly.attempts[0].remaining_calls, 1);
          await assert.rejects(ext.driverRepair(config,load(),{reason:reason+" changed",response_recovery:apply}), /preview changed/);
          const originalReceipt = readFileSync(firstReceipt, "utf8");
          writeFileSync(firstReceipt, originalReceipt+"\n");
          await assert.rejects(ext.driverRepair(config,load(),{reason,response_recovery:apply}), /receipt changed/);
          writeFileSync(firstReceipt, originalReceipt);
          const queued = await ext.driverRepair(config,load(),{reason,response_recovery:apply});
          assert.equal(queued.attempts[0].retry.output_tokens, retry.output_tokens);
          assert.equal(calls.length, 1, "preview and apply never dispatch a call");
          assert.equal(readFileSync(firstReceipt, "utf8"), originalReceipt);
        }
        ext.setFaultInjectorForTests(point=>{if(point==="after-response-correction-receipt" && calls.length === 2) throw new Error("Crash with clarification receipt");});
        await assert.rejects(ext.resumeRecord(config,load(),ui), /Crash with clarification receipt/);
        beforeReplay = observeMovers("before_receipt_replay", null);
        assert.equal(reviews().length, 2);
        ext.setFaultInjectorForTests(point => { if (point === "after-round-verdicts") throw new ext.AwaitingInput("Stop before review decision"); });
        await assert.rejects(ext.resumeRecord(config,load(),ui), /Stop before review decision/);
        assert.equal(calls.length,2,"replaying the saved clarification does not call the reviewer again");
        assert.ok(calls.every(body => body.tools === undefined));
        if (transportFailure) {
          assert.equal(calls[1].max_tokens, transition === "verdict-rate-limited" ? 512 : 1024);
          assert.equal(calls[1].model, calls[0].model);
        }
        const packet = JSON.parse(calls[0].messages[1].content);
        assert.equal(packet.feedback.contract,"submission-feedback/v1");
        assert.equal(packet.feedback.issue.code,"pass_with_unverified");
        assert.equal(packet.feedback.attempt_id,rejected.attempt_id);
        const fresh = reviews();
        const final = legacyCap && observeRecovery ? await ext.workflowStatus(config, repo, id) : undefined;
        const after = final && observeMovers("final", final.state, fresh.length === 3 ? "admitted" : undefined);
        if (beforeReplay && after) {
          assert.equal(after.scripted_retry_authorizations, 1);
          assert.equal(after.admitted_verdicts - beforeReplay.admitted_verdicts, 1);
          assert.equal(after.coder_launches, beforeReplay.coder_launches);
          assert.equal(after.full_reviewer_launches, beforeReplay.full_reviewer_launches);
          assert.equal(after.correction_calls_reserved, beforeReplay.correction_calls_reserved);
        }
        for (const verdict of originalVerdicts) assert.deepEqual(fresh.find(item => item.id === verdict.id),verdict);
        const incomplete = fresh.find(item => !originalVerdicts.some(v => v.id === item.id));
        assert.equal(incomplete.passed,false);
        assert.deepEqual(incomplete.findings,[]);
        assert.deepEqual(incomplete.unverified,packet.unverified);
        assert.deepEqual(task().submitted_commits,before.submitted_commits);
        assert.equal(task().attempts,before.attempts);
        assert.equal(call("reviews.rounds.list",{task_id:lane.task_id,page}).items.length,1);
        const state=call("supervision.snapshot",{run_id:id});
        assert.deepEqual(state.review_corrections[0].turns.map(turn => turn.result.code),[transportFailure ? "transport_failed" : "invalid_patch","clarify_verdict"]);
        if (transportFailure) {
          firstTurnPreserved = JSON.stringify(state.review_corrections[0].turns[0]) === JSON.stringify(previousTurn);
          assert.deepEqual(state.review_corrections[0].turns[0], previousTurn);
          assert.equal(state.review_corrections[0].retry.ordinal, 2);
          await assert.rejects(ext.driverRepair(config,load(),{reason,response_recovery:{mode:"preview",attempt_ids,retry:{output_tokens:1024}}}), /cannot use another call/);
        }
        assert.equal(state.attempts.find(item => item.id === rejected.attempt_id).outcome,"failed");
        assert.equal((await ext.workflowStatus(config,repo,id)).submission_feedback.filter(item => item.status === "accepted").length,3);
        const finalStatus = await ext.workflowStatus(config,repo,id);
        assert.equal(finalStatus.state, "idle", `The truncated correction pauses without a stale stopped error: ${JSON.stringify(finalStatus.status?.blocked ?? finalStatus.status)}`);
        // The Movers case reports its one final observation through observeMovers.
        if (observeRecovery && !legacyCap) report({
          point: "final",
          fixture: transition,
          workflow_state: finalStatus.state,
          transport_blocker: transportBlocker,
          first_turn_preserved: firstTurnPreserved,
          scripted_retry_authorizations: state.review_corrections[0].retry ? 1 : 0,
          admitted_verdicts: fresh.length,
          peer_verdicts: originalVerdicts.length,
          peer_verdicts_preserved: originalVerdicts.every(verdict => JSON.stringify(fresh.find(item => item.id === verdict.id)) === JSON.stringify(verdict)),
          incomplete_passed: incomplete.passed,
          incomplete_findings: incomplete.findings.length,
          incomplete_unverified: incomplete.unverified?.length ?? 0,
          review_rounds: call("reviews.rounds.list",{task_id:lane.task_id,page}).items.length,
          coding_attempts: before.attempts,
          coder_launches: evidence.coderLaunches(evidence.readLaunches(state_dir)).length,
          full_reviewer_launches: evidence.reviewerLaunches(evidence.readLaunches(state_dir)).length,
          correction_calls_reserved: (state.review_corrections ?? []).flatMap((plan: { turns?: unknown[] }) => plan.turns ?? []).length,
          mock_provider_calls: calls.length,
          rejected_attempt_outcome: state.attempts.find(item => item.id === rejected.attempt_id).outcome,
        });
      } finally {
        await new Promise<void>(resolve=>server.close(()=>resolve()));
        for(const [key,value] of Object.entries(savedEnv)) if(value===undefined) delete process.env[key]; else process.env[key]=value;
      }
      return;
    }
    if (transition === "scoped-recheck" || responseRecovery) {
      const pause = (point: string) => { if (point === "after-round-verdicts") throw new ext.AwaitingInput("historical fixture"); };
      ext.setFaultInjectorForTests(pause);
      await assert.rejects(ext.startFeature(config,repo,spec,ui,undefined,{graph}), /historical fixture/);
      const id = readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const load = () => ext.workflowRecord(config, repo, id);
      const record = load();
      const lane = record.graph.lanes.build;
      const task_id = lane.task_id;
      const call = (op: string, params: unknown) => JSON.parse(cli("--credential-file",credential_file,"call",
        `tesselate.v1.${op}`,"--params",JSON.stringify(params),"--idempotency-key",randomUUID()));
      const page = {limit:100,after:null};
      const reviews = () => call("reviews.list",{task_id,page}).items;
      const task = () => call("tasks.list",{run_id:id,page}).items.find(t=>t.id===task_id);
      const ids = reviews().flatMap(r=>r.findings.map(f=>f.id));
      assert.equal(ids.length,2);
      const originalVerdicts = reviews();
      config.driver_credential_file = JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","driver",
        "--actor-name","recheck-driver","--idempotency-key","recheck-driver")).credential_file;
      await ext.attachDriver(config,record,"Supervise fixture recovery");
      const reason = "Reproduce an earlier revision before disposition";
      await ext.extendPolicy(config,record,{reason,human_source:"Fixture authorizes a historical coding repair",task_id,repair:{authorize:true}});
      call("tasks.repair",{run_id:id,task_id,mode:"retry_once",reason});
      Object.assign(lane,{phase:"revision",round:2,round_id:undefined,commit_refs:undefined,previous_finding_ids:[]});
      await assert.rejects(ext.resumeRecord(config,record,ui), /historical fixture/);
      const before = task();
      call("reviews.disposition",{task_id,dispositions:ids.map((finding_id,index)=>({finding_id,
        disposition:index ? "accepted" : "fixed",reason:"Fixture inspection after full review"}))});
      ext.setFaultInjectorForTests(()=>{});
      const ask = {...ui,select:async()=>{throw new ext.AwaitingInput("show scope");}};
      await assert.rejects(ext.resumeRecord(config,load(),ask),/show scope/);
      const prompt = (await ext.workflowStatus(config,repo,id)).waiting;
      assert.equal(prompt.choices[0],"Re-review unchanged commits");
      assert.equal(prompt.id,ext.promptId({runId:id},prompt.kind,prompt.question,prompt.choices));
      for (const finding of ids) assert.ok(prompt.question.includes(finding));
      const observeAutoRecovery = transition === "response-auto" ? observeRecovery : undefined;
      const observe = (point: RecoveryObservation["point"], mock_provider_calls: number, workflow_state: string | null = null) => {
        if (!observeAutoRecovery) return;
        const { verdicts, ...counts } = recoveryCounts(state_dir, call, id, task_id);
        const observation = { point, workflow_state, ...counts, mock_provider_calls, conflicting_reviewer_verdicts: null };
        observeAutoRecovery(observation);
        return observation;
      };
      const beforeScopedReview = observe("before_scoped_review", 0);
      let beforeReplay: RecoveryObservation | undefined;
      let after: RecoveryObservation | undefined;
      ext.setFaultInjectorForTests((point:string)=>{if(point==="after-recheck-request") throw new ext.AwaitingInput("crash after native request");});
      await assert.rejects(ext.resumeRecord(config,load(),ui),/crash after native request/);
      ext.setFaultInjectorForTests(()=>{});
      let done;
      if (responseRecovery) {
        const historical = transition === "response-recovery";
        const savedEnv = { TESSELATE_CORRECTION_URL: process.env.TESSELATE_CORRECTION_URL, TESSELATE_CORRECTION_MODEL: process.env.TESSELATE_CORRECTION_MODEL };
        const calls: any[] = [];
        const server = createServer(async (req, res) => {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const body = JSON.parse(Buffer.concat(chunks).toString());
          calls.push(body);
          const request = JSON.parse(body.messages[1].content);
          const patch = { ref:request.ref,reason:transition === "response-bound" ? "This rationale was never present in the original review" : request.original_summary };
          res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({ model:body.model,choices:[{ finish_reason:"stop",message:{content:JSON.stringify(patch)} }],
            usage:{prompt_tokens:123,completion_tokens:39} }));
        });
        await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
        try {
          delete process.env.TESSELATE_CORRECTION_MODEL;
          delete process.env.TESSELATE_CORRECTION_URL;
          if (historical) {
            ext.setFaultInjectorForTests(point=>{if(point==="before-automatic-response-correction") throw new Error("historical invalid output");});
            await assert.rejects(ext.resumeRecord(config,load(),ask), /historical invalid output/);
            const status = await ext.workflowStatus(config,repo,id);
            const attempt_ids = status.response_corrections.preview_candidates.map(a=>a.attempt_id).sort();
            assert.equal(attempt_ids.length,2);
            const reason = "Recover the two saved model replies";
            const worker = Object.values(load().workers).find(w => w.attempt?.id === attempt_ids[0])!;
            const originalLog = readFileSync(worker.log);
            writeFileSync(worker.log, Buffer.concat([originalLog, Buffer.from("tampered")]));
            try {
              await assert.rejects(ext.driverRepair(config,load(),{reason,response_recovery:{mode:"preview",attempt_ids}}), /log hash mismatch/);
            } finally { writeFileSync(worker.log,originalLog); }
            const preview = await ext.driverRepair(config,load(),{reason,response_recovery:{mode:"preview",attempt_ids}});
            assert.deepEqual(preview.attempts.map(a=>a.diagnostic).sort(),["missing_array","missing_assessment"]);
            assert.equal(preview.attempts.find(a=>a.missing_ref).transport_blocker,"correction_transport_unavailable");
            assert.equal(call("supervision.snapshot",{run_id:id}).review_corrections,undefined);
            await assert.rejects(ext.driverRepair(config,load(),{reason,response_recovery:{mode:"apply",attempt_ids,preview_hash:"0".repeat(64)}}), /preview changed/);
            const recovery = {reason,response_recovery:{mode:"apply",attempt_ids,preview_hash:preview.preview_hash}};
            const queued = await ext.driverRepair(config,load(),recovery);
            assert.equal(queued.status,"queued");
            assert.deepEqual(await ext.driverRepair(config,load(),recovery),queued);
            ext.setFaultInjectorForTests(()=>{});
            await assert.rejects(ext.resumeRecord(config,load(),ask), /correction_transport_unavailable/);
            const normalized = (await ext.workflowStatus(config,repo,id)).response_corrections;
            assert.equal(normalized.plans.find(a=>a.diagnostic==="missing_array").state,"admitted");
            assert.equal(calls.length,0);
          }
          process.env.TESSELATE_CORRECTION_MODEL="fixture-review-model";
          process.env.TESSELATE_CORRECTION_URL=`http://127.0.0.1:${server.address().port}/v1/chat/completions`;
          ext.setFaultInjectorForTests(point=>{if(point==="after-response-correction-receipt") throw new Error("controller crash after correction receipt");});
          await assert.rejects(ext.resumeRecord(config,load(),ask), /controller crash after correction receipt/);
          beforeReplay = observe("before_receipt_replay", calls.length);
          assert.equal(calls.length,1);
          ext.setFaultInjectorForTests(()=>{});
          if (transition === "response-bound") {
            await assert.rejects(ext.resumeRecord(config,load(),ask), /correction_calls_exhausted/);
            assert.equal(calls.length,2);
            await assert.rejects(ext.resumeRecord(config,load(),ask), /correction_calls_exhausted/);
            assert.equal(calls.length,2,"a stopped correction cannot receive a fresh allowance");
            const state=call("supervision.snapshot",{run_id:id});
            const exhausted = state.review_corrections.find(p=>p.missing_ref);
            assert.deepEqual(exhausted.turns.map(t=>t.result.code),["invalid_patch","invalid_patch"]);
            const status = await ext.workflowStatus(config,repo,id);
            const plan = status.response_corrections.plans.find(p=>p.attempt_id===exhausted.attempt_id);
            assert.equal(plan.calls_used,2);
            assert.equal(plan.calls_limit,2);
            assert.equal(plan.remaining_calls,0);
            const feedback = status.submission_feedback.find(item=>item.attempt_id===exhausted.attempt_id);
            assert.match(feedback.issue.message,/2 of 2/);
            assert.match(feedback.issue.message,/no further correction calls/);
            assert.equal(feedback.remedy,undefined);
            assert.equal(status.response_corrections.retry_candidates.length,0);
            assert.equal(calls.length,2,"status inspection must not spend another call");
            assert.equal(call("reviews.rounds.list",{task_id,page}).items.length,3);
            assert.equal(reviews().filter(r=>r.round_id===load().graph.lanes.build.round_id).length,1);
            assert.deepEqual(task().submitted_commits,before.submitted_commits);
            assert.equal(task().attempts,before.attempts);
            const currentRoundVerdicts = reviews().filter(r=>r.round_id===load().graph.lanes.build.round_id);
            if (observeRecovery) report({
              point: "final",
              fixture: "response-bound",
              workflow_state: status.state,
              affected_attempt_id: exhausted.attempt_id,
              blocked: plan.blocked ?? null,
              calls_used: plan.calls_used,
              calls_limit: plan.calls_limit,
              remaining_calls: plan.remaining_calls,
              retry_candidates: status.response_corrections.retry_candidates.length,
              remedy: feedback.remedy ?? null,
              provider_calls_after_restarts: calls.length,
              admitted_verdicts: reviews().length,
              peer_verdicts_preserved: originalVerdicts.every(verdict => JSON.stringify(reviews().find(item => item.id === verdict.id)) === JSON.stringify(verdict)),
              review_rounds: call("reviews.rounds.list",{task_id,page}).items.length,
              coding_attempts: task().attempts,
              coder_launches: evidence.coderLaunches(evidence.readLaunches(state_dir)).length,
              full_reviewer_launches: evidence.reviewerLaunches(evidence.readLaunches(state_dir)).length,
              correction_calls_reserved: (call("supervision.snapshot",{run_id:id}).review_corrections ?? []).flatMap((plan: { turns?: unknown[] }) => plan.turns ?? []).length,
              mock_provider_calls: calls.length,
              current_round_verdicts: currentRoundVerdicts.length,
              current_round_passes: currentRoundVerdicts.filter(review => review.passed).length,
            });
            return;
          }
          done = await ext.resumeRecord(config,load(),ask);
          if (observeAutoRecovery) after = observe("final", calls.length, (await ext.workflowStatus(config, repo, id)).state);
          assert.equal(calls.length,1,"receipt replay makes no second model call");
          assert.equal(calls[0].max_tokens,512);
          assert.equal(calls[0].n,1);
          assert.equal(calls[0].tools,undefined);
          assert.equal(calls[0].stream,false);
          assert.ok(!JSON.stringify(calls[0]).includes("Only reviewer one"));
          const status = await ext.workflowStatus(config,repo,id);
          assert.equal(status.response_corrections.metrics.zero_call_normalizations,1);
          assert.equal(status.response_corrections.metrics.accepted_patches,1);
          assert.ok(status.response_corrections.plans.every(p=>p.state==="admitted"));
          const state=call("supervision.snapshot",{run_id:id});
          assert.equal(state.attempts.filter(a=>a.label.includes("reviewer") && a.label.endsWith("-round-3")).length,2);
          assert.ok(state.attempts.filter(a=>a.label.includes("reviewer") && a.label.endsWith("-round-3")).every(a=>a.outcome==="failed"));
          assert.ok(state.review_corrections.some(p=>p.turns[0]?.result.patch.reason.includes("reconciliation note is absent")));
        } finally {
          await new Promise<void>(resolve=>server.close(()=>resolve()));
          for(const [key,value] of Object.entries(savedEnv)) if(value===undefined) delete process.env[key]; else process.env[key]=value;
        }
      } else done = await ext.resumeRecord(config,load(),ask);
      if (beforeScopedReview && beforeReplay && after) {
        assert.equal(after.workflow_state, "finished");
        assert.equal(after.coding_attempts, beforeScopedReview.coding_attempts);
        assert.equal(after.coder_launches, beforeScopedReview.coder_launches);
        assert.equal(after.full_reviewer_launches - beforeScopedReview.full_reviewer_launches, 2, "only the two scoped reviewers launch");
        assert.equal(after.full_reviewer_launches, beforeReplay.full_reviewer_launches, "receipt replay does not relaunch a reviewer");
        assert.equal(after.review_rounds, beforeReplay.review_rounds);
        assert.equal(after.correction_calls_reserved, beforeReplay.correction_calls_reserved);
      }
      assert.equal(done.phase,"done");
      assert.equal(done.validation_passed,true);
      assert.deepEqual(task().submitted_commits,before.submitted_commits);
      assert.equal(task().attempts,before.attempts);
      const rounds = call("reviews.rounds.list",{task_id,page}).items;
      assert.equal(rounds.length,3);
      const recheck = rounds.find(r=>r.recheck);
      assert.deepEqual(recheck.recheck.dispositions.map(d=>d.disposition).sort(),["accepted","fixed"]);
      const fresh = reviews().filter(r=>r.round_id===recheck.id);
      assert.equal(fresh.length,2);
      const finalState = call("supervision.snapshot",{run_id:id});
      const ready = finalState.checkpoints.find(c=>c.reason==="before-readiness");
      for (const item of ready.packet.reviews) {
        assert.equal(item.recheck_of,recheck.recheck.source_round_id);
        if (!responseRecovery) {
          const manifest = ready.packet.artifact_manifest.find(a=>a.id===item.full_artifact_id);
          const artifact = finalState.artifacts.find(a=>a.id===item.full_artifact_id);
          const original = fresh.find(review=>review.id===item.id);
          assert.ok(manifest && artifact && original, "large review must reference retained original evidence");
          assert.equal(manifest.hash, artifact.hash);
          assert.equal(manifest.bytes, Buffer.byteLength(artifact.content));
          assert.equal(createHash("sha256").update(JSON.stringify(artifact.content)).digest("hex"), artifact.hash);
          const stored = JSON.parse(artifact.content);
          assert.equal(stored.id, original.id);
          assert.equal(stored.round_id, original.round_id);
          assert.equal(stored.reviewer, original.reviewer);
          assert.equal(stored.passed, original.passed);
          assert.equal(stored.summary, original.summary);
          assert.deepEqual(stored.resolved_findings, original.resolved_findings, "all assessment text survives intact");
          for (const assessment of stored.resolved_findings) assert.equal(assessment.reason,
            "Independently checked disposition and scoped evidence on this SHA" + " Specific test evidence.".repeat(45));
          assert.equal(stored.candidate.commit_id, done.last_head);
          assert.deepEqual(stored.findings, original.findings);
          assert.deepEqual(stored.unverified, original.unverified);
          assert.ok(Buffer.byteLength(artifact.content)>2048, "the historical large-evidence path was exercised");
        }
      }
      for (const review of fresh) assert.deepEqual(review.resolved_findings.map(a=>a.finding_id).sort(),ids.sort());
      if (transition === "response-auto") {
        const status = await ext.workflowStatus(config, repo, id);
        assert.equal(status.finding_verification?.status, "available", status.finding_verification?.reason);
        assert.equal(status.finding_verification.delivered_commit, done.last_head);
        const checked = status.finding_verification.findings.filter(finding => ids.includes(finding.finding_id));
        assert.equal(checked.length, ids.length);
        assert.ok(checked.every(finding => finding.basis === "independently_reviewed" && finding.reviewer_count === 2));
        assert.deepEqual(checked.map(finding => finding.disposition).sort(), ["accepted", "fixed"]);
        const completion = JSON.parse(readFileSync(join(state_dir, "omp-runs", id, "completion.json"), "utf8"));
        assert.match(completion.summary, /finding dispositions: 2 independently reviewed, 0 not independently verified/);
      }
      return;
    }
    if (["resume-reconciliation","resume-pending-checkpoints","resume-auto-recovery","resume-malformed-recovery","resume-malformed-bound"].includes(transition!)) {
      let injected = false;
      ext.setFaultInjectorForTests(point => {
        if (point === "after-decision-apply" && !injected) {
          injected = true;
          throw new Error("Fixture controller launch failure before coder reservation");
        }
      });
      const recoverySpec = ["resume-auto-recovery","resume-malformed-recovery","resume-malformed-bound"].includes(transition!) ? {...spec,supervision:{enabled:true,max_review_seconds:20,max_worker_seconds:20}} : spec;
      await assert.rejects(ext.startFeature(config, repo, recoverySpec, ui, undefined, {graph}), error => error instanceof ext.AwaitingInput);
      ext.setFaultInjectorForTests(() => {});
      const id = readdirSync(join(state_dir, "omp-runs")).find(ext.isRunId)!;
      let record = ext.workflowRecord(config, repo, id);
      const snapshot = () => JSON.parse(cli("--credential-file", credential_file, "call", "tesselate.v1.supervision.snapshot", "--params", JSON.stringify({run_id:id})));
      const launches = () => readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
      const nativeRun = () => JSON.parse(cli("--credential-file", credential_file, "call", "tesselate.v1.runs.list", "--params", JSON.stringify({project_id:record.project_id,page:{limit:100,after:null}}))).items.find(r => r.id === id);
      const beforeRun = nativeRun();
      const issued = JSON.parse(cli("--credential-file", credential_file, "credential", "issue", "--role", "driver", "--actor-name", "recovery-driver", "--idempotency-key", "recovery-driver"));
      config.driver_credential_file = issued.credential_file;
      await ext.attachDriver(config, record, "Relay the fixture human's scoped recovery answers");
      const hold = snapshot().checkpoints.find(c => c.status === "needs-human");
      const answer = (checkpoint, choice) => ({checkpoint_id:checkpoint.id,spec_revision:checkpoint.spec_revision,evidence_version:checkpoint.evidence_version,choice,human_source:`Fixture human explicitly selected ${choice} for ${checkpoint.id}`});
      const noCode = () => {
        assert.equal(launches().filter(w => w.role === "coder").length, 0);
        assert.ok(!snapshot().attempts.some(a => a.role === "coder"));
        assert.ok(!record.validation_execution);
      };
      if (["resume-auto-recovery","resume-malformed-recovery","resume-malformed-bound"].includes(transition!)) {
        await ext.resolveSupervisor(config,record,answer(hold,"hold"));
        const command = command => JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.command",
          "--params",JSON.stringify({run_id:id,expected_version:snapshot().version,command}),"--idempotency-key",randomUUID())).value;
        command({kind:"apply",checkpoint_id:hold.id});
        const legacyPath=join(root,"legacy-resume.ts");
        let legacySource=readFileSync(join(root,"tesselate.ts"),"utf8");
        for(const line of ["  if (retry) await recoverResumeCheckpoints(config, record, reason, humanSource);","  await reconcileResumeCheckpoints(config, record);"]) {
          assert.ok(legacySource.includes(line));legacySource=legacySource.replace(line,"");
        }
        writeFileSync(legacyPath,legacySource);
        const legacy=await import(pathToFileURL(legacyPath).href);
        await assert.rejects(legacy.resumeRecord(config,record,ui,undefined,true,"Legacy retry audit does not reach the supervisor"),/Supervisor stopped/);
        record=ext.workflowRecord(config,repo,id);
        const historical=snapshot();
        const stops=historical.checkpoints.filter(c=>c.status==="applied" && c.proposal?.decision.action==="stop");
        assert.equal(stops.length,2);
        assert.equal(launches().filter(w=>w.role==="coder").length,1);
        assert.equal(record.spec.supervision.max_checkpoint_seconds,undefined);
        const source="Fixture human explicitly requests resuming this same run after the operational diagnosis";
        if (transition === "resume-malformed-bound") {
          await assert.rejects(ext.resumeRecord(config,record,ui,undefined,true,"Recover with one bounded automatic malformed-response retry",source));
          const state=snapshot();
          assert.equal(state.driver_repairs.length,2);
          const failed=state.checkpoints.find(c=>c.status==="failed");
          assert.equal(failed.attempts,3);assert.equal(failed.attempt_limit,3);
          assert.equal(state.attempts.filter(a=>a.role==="supervisor" && a.outcome==="failed").length,2);
          assert.equal(launches().filter(w=>w.role==="coder").length,1);
          assert.ok(!record.validation_execution);
          assert.equal(nativeRun().started_at,beforeRun.started_at);assert.deepEqual(nativeRun().limits,beforeRun.limits);
          console.log("PASS malformed recovery bound: two terminal invalid responses stop the invocation; no third automatic attempt or coder launch");
          return;
        }
        record=await ext.resumeRecord(config,record,ui,undefined,true,"Resume should recover operational checkpoints without manual repair commands",source);
        assert.equal(record.phase,"done");assert.equal(record.validation_passed,true);
        const state=snapshot();
        assert.equal(state.driver_repairs.length,transition === "resume-malformed-recovery" ? 2 : 1);
        if (transition === "resume-malformed-recovery") {
          assert.equal(state.driver_repairs[1].assessment_grants.length,1);
          assert.equal(state.driver_repairs[1].assessment_grants[0].previous_limit,2);
          assert.equal(state.driver_repairs[1].assessment_grants[0].next_limit,3);
          const failed = state.checkpoints.find(c=>c.error && c.attempts===2 && c.attempt_limit===2);
          assert.ok(failed);assert.equal(failed.status,"superseded");
        }
        const receipt=state.driver_repairs[0];
        assert.equal(receipt.human_source,source);assert.deepEqual(receipt.released_holds,[hold.id]);
        const old=historical.checkpoints.find(c=>c.id===hold.id);
        assert.deepEqual(state.checkpoints.find(c=>c.id===hold.id),{...old,status:"superseded"});
        const stopped=stops.find(c=>c.reason==="reviews-complete");
        assert.deepEqual(state.checkpoints.find(c=>c.id===stopped.id),{...stopped,status:"superseded"});
        const firstReplacement=state.checkpoints.find(c=>c.supersedes===stopped.id);
        const replacement=transition === "resume-malformed-recovery" ? state.checkpoints.find(c=>c.supersedes===firstReplacement.id) : firstReplacement;
        assert.equal(replacement.attempts,transition === "resume-malformed-recovery" ? 3 : 2);assert.equal(replacement.proposal.decision.action,"correct");
        assert.notEqual(replacement.evidence_version,stopped.evidence_version);
        assert.ok(replacement.packet.operational_recovery.some(r=>r.human_source===source && r.released_holds.includes(hold.id)));
        assert.ok(replacement.packet.prior_decisions.some(d=>d.id===hold.id && d.effective===false));
        for (const decision of replacement.packet.prior_decisions) {
          assert.ok(decision.summary.length <= 160, "prior-decision prose is bounded evidence, not the authoritative record");
          assert.ok(decision.human_answer === null || typeof decision.human_answer.choice === "string");
          assert.ok(decision.decision !== null || decision.id);
        }
        assert.ok(replacement.packet.reviews.some(r=>!r.passed && r.findings.length));
        assert.equal(launches().filter(w=>w.role==="coder").length,2);
        assert.ok(state.resolutions.length>0);
        assert.equal(nativeRun().started_at,beforeRun.started_at);assert.deepEqual(nativeRun().limits,beforeRun.limits);
        assert.equal(state.checkpoints.filter(c=>c.reason==="after-human").length,0);
        const count=launches().length;
        await ext.resumeRecord(config,record,ui,undefined,true,"Completed replay",source);
        assert.equal(launches().length,count);
        console.log("PASS automatic resume recovery: omitted timeout default, stale hold context, two stops, one human-authorized resume, correction and exact-SHA validation");
        return;
      }
      if (transition === "resume-pending-checkpoints") {
        await ext.resolveSupervisor(config, record, answer(hold, "continue-after-diagnosis"));
        const command = command => JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.command",
          "--params",JSON.stringify({run_id:id,expected_version:snapshot().version,command}),"--idempotency-key",randomUUID())).value;
        const open = (key, decision) => {
          let state = command({kind:"open",key,reason:"workflow-failure",task_id:null,candidate:null,packet:{}});
          const checkpoint = state.checkpoints.at(-1);
          command({kind:"start",checkpoint_id:checkpoint.id});
          state = command({kind:"propose",proposal:{checkpoint_id:checkpoint.id,spec_revision:checkpoint.spec_revision,
            evidence_version:checkpoint.evidence_version,candidate:null,decision,finding_groups:[],summary:"Independent fixture recovery gate"}});
          return state.checkpoints.find(c => c.id === checkpoint.id);
        };
        const second = open("second-human-hold",{action:"escalate",question:{question:"Is the independent recovery gate cleared?",
          choices:["hold","continue-after-diagnosis"],recommendation:"hold",rationale:"One answer cannot clear another gate",blocked:"implementation"}});
        record.error = "Preserved controller failure";
        const count = launches().length;
        await assert.rejects(ext.resumeRecord(config,record,ui,undefined,true,"Only one of two human gates has an answer"),error => error instanceof ext.AwaitingInput && error.message.includes(second.id));
        assert.equal(record.error,"Preserved controller failure");
        assert.equal(snapshot().checkpoints.find(c => c.id === second.id).answer,null);
        assert.equal(snapshot().checkpoints.find(c => c.id === hold.id).status,"decided");
        assert.equal(launches().length,count);
        noCode();
        const lane = Object.values(record.graph.lanes)[0];
        assert.throws(() => command({kind:"reserve_attempt",attempt:{id:randomUUID(),label:"bypass-pending-hold",role:"coder",task_id:lane.task_id,
          started_at:new Date().toISOString(),deadline_at:new Date(Date.now()+10000).toISOString(),outcome:"reserved",receipt:null}}),/stopped.*checkpoint/);
        const stopped = open("independent-stop",{action:"stop"});
        command({kind:"apply",checkpoint_id:stopped.id});
        await assert.rejects(ext.resumeRecord(config,record,ui,undefined,true,"Retry is not stop supersession"),error => error.message.includes(stopped.id) && /stopped checkpoint.*feature repair/.test(error.message));
        assert.equal(record.error,"Preserved controller failure");
        assert.equal(launches().length,count);
        noCode();
        assert.equal(nativeRun().started_at,beforeRun.started_at);
        assert.deepEqual(nativeRun().limits,beforeRun.limits);
        console.log("PASS resume pending gates: one answer cannot clear another hold, native dispatch stays fenced, stopped checkpoints stay stopped");
        return;
      }
      await ext.resolveSupervisor(config, record, answer(hold, "hold"));
      await assert.rejects(ext.resumeRecord(config, record, ui, undefined, true, "Retry requested, but this reason does not release a human hold"), error => error instanceof ext.AwaitingInput);
      noCode();
      let state = snapshot();
      const original = state.checkpoints.find(c => c.id === hold.id);
      assert.equal(original.status, "applied");
      assert.deepEqual(original.answer.choice, "hold");
      const followup = state.checkpoints.find(c => c.status === "needs-human");
      assert.equal(followup.reason, "after-human");
      assert.ok(followup.packet.prior_decisions.some(d => d.id === hold.id && d.human_answer?.choice === "hold"));
      const beforeRetry = launches().length;
      await assert.rejects(ext.resumeRecord(config, record, ui, undefined, true, "Please continue, but no actual human answer was submitted"), error => error instanceof ext.AwaitingInput);
      assert.equal(launches().length, beforeRetry);
      noCode();
      await assert.rejects(ext.resolveSupervisor(config, record, {...answer(followup,"continue-after-diagnosis"),spec_revision:followup.spec_revision+1}), /stale/);
      await assert.rejects(ext.resolveSupervisor(config, record, {...answer(followup,"continue-after-diagnosis"),evidence_version:"stale"}), /stale/);
      await assert.rejects(ext.resolveSupervisor(config, record, {...answer(followup,"continue-after-diagnosis"),checkpoint_id:randomUUID()}));
      await ext.resolveSupervisor(config, record, answer(followup, "continue-after-diagnosis"));
      record = await ext.resumeRecord(config, record, ui, undefined, true, "The fixture human explicitly cleared the followup question after diagnosis");
      assert.equal(record.phase, "done");
      assert.equal(record.validation_passed, true);
      state = snapshot();
      const completed = nativeRun();
      assert.equal(completed.status, "completed");
      assert.equal(completed.started_at, beforeRun.started_at);
      assert.deepEqual(completed.limits, beforeRun.limits);
      assert.equal(state.checkpoints.find(c => c.id === hold.id).answer.choice, "hold");
      assert.equal(state.checkpoints.find(c => c.id === followup.id).answer.choice, "continue-after-diagnosis");
      const reviewGate = state.checkpoints.find(c => c.reason === "reviews-complete");
      assert.ok(reviewGate.packet.prior_decisions.some(d => d.human_answer?.choice === "hold"));
      assert.ok(reviewGate.packet.prior_decisions.some(d => d.human_answer?.choice === "continue-after-diagnosis"));
      assert.equal(reviewGate.proposal.decision.action, "correct");
      assert.ok(state.resolutions.length > 0);
      assert.equal(launches().filter(w => w.role === "coder").length, 2);
      assert.equal(state.checkpoints.filter(c => c.reason === "after-human").length, 2);
      const count = launches().length;
      await ext.resumeRecord(config, record, ui);
      assert.equal(launches().length, count);
      assert.equal(snapshot().checkpoints.length, state.checkpoints.length);
      console.log("PASS resume reconciliation: global hold, scoped human clearance, failed review, correction and exact-candidate validation");
      return;
    }
    if (defaultWorkerDeadline) {
      config.binary = join(bin, "delayed-coordinator");
      writeFileSync(config.binary, `#!/usr/bin/env node
const cp=require('node:child_process');
const args=process.argv.slice(2);
if(args.includes('tesselate.v1.runs.list')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,75);
const result=cp.spawnSync(${JSON.stringify(binary)},args,{stdio:'inherit'});
if(result.error) throw result.error;
process.exit(result.status ?? 1);
`, {mode:0o755});
      const record = await ext.startFeature(config, repo, spec, ui, undefined, {graph});
      assert.equal(record.phase, "done");
      assert.equal(record.validation_passed, true);
      const state = JSON.parse(cli("--credential-file", credential_file, "call", "tesselate.v1.supervision.snapshot",
        "--params", JSON.stringify({run_id:record.run_id})));
      const workers = state.attempts.filter(a => a.role === "coder" || a.role === "advisory");
      assert.ok(workers.some(a => a.role === "coder"));
      assert.ok(workers.some(a => a.role === "advisory"));
      for (const attempt of workers) {
        assert.equal(Date.parse(attempt.deadline_at) - Date.parse(attempt.started_at), 7_200_000);
        assert.equal(attempt.outcome, "succeeded");
      }
      for (const attempt of state.attempts.filter(a => a.role === "reviewer" || a.role === "supervisor")) {
        assert.ok(Date.parse(attempt.deadline_at) - Date.parse(attempt.started_at) <= 20_000);
      }
      assert.ok(state.attempts.filter(a => a.role === "reviewer").length >= 2);
      const workerEntries = Object.entries(record.workers);
      assert.ok(workerEntries.length >= 4, "coder, advisory and two reviewers each received an attempt");
      for (const [, worker] of workerEntries) {
        const attempt = worker.attempt!;
        assert.ok(attempt.budget, `${worker.role} ${attempt.id} has a derived attempt budget`);
        assert.equal(attempt.deadline_at, attempt.budget!.deadline_at);
        assert.ok(attempt.budget_path && existsSync(attempt.budget_path), "the attempt-scoped snapshot exists");
        const snapshot = JSON.parse(readFileSync(attempt.budget_path!, "utf8"));
        assert.equal(snapshot.attempt_id, attempt.id);
        assert.equal(snapshot.immutable, true);
        assert.equal(snapshot.deadline_at, attempt.deadline_at);
        const prompt = JSON.parse(readFileSync(attempt.prompt_path!, "utf8")).prompt as string;
        assert.match(prompt, /Attempt budget for this invocation/);
        assert.ok(prompt.includes(`hard deadline ${attempt.deadline_at}`), "the prompt names the same hard deadline as the runner");
        assert.ok(prompt.includes(attempt.budget_path!), "the prompt names the readable snapshot");
        assert.match(prompt, /takes effect only on a later invocation/);
        assert.match(prompt, /short labeled attempt-clock note may follow a tool result/,
          "the prompt discloses the reminder boundary without promising more time");
        if (worker.role === "reviewer") {
          assert.equal(attempt.budget!.soft_seconds, 15);
          assert.match(prompt, /Soft target 15s/);
        }
      }
      const launched = readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
      assert.ok(launched.length >= 4);
      assert.ok(launched.every(worker => worker.extension?.endsWith("deadline-reminder.mjs")),
        `stock OMP keeps discovery off and loads the reminder extension explicitly: ${JSON.stringify(launched.map(worker => ({ role: worker.role, extension: worker.extension })))}`);
      assert.ok(launched.every(worker => worker.reminderEnv === true),
        `each launch gets its own immutable budget snapshot path for delivery: ${JSON.stringify(launched.filter(worker => !worker.reminderEnv).map(worker => ({ role: worker.role, extension: worker.extension })))}`);
      assert.ok(workerEntries.some(([, worker]) => (worker.capacity_wait_ms ?? 0) > 0),
        "capacity queuing is recorded rather than shortening an attempt");
      const listed = await ext.workflowStatus(config, repo, record.run_id);
      assert.equal(listed.deadline.authority.attachment_required, true);
      assert.equal(listed.deadline.authority.driver_attached, false);
      assert.match(listed.deadline.authority.change_requires, /attached Driver/);
      assert.equal(listed.deadline.prospective.reviewer.limit_seconds, 20);
      assert.equal(listed.deadline.prospective.coder.limit_seconds, 7_200);
      assert.equal(listed.deadline.prospective.supervisor.limit_seconds, 20);
      console.log("PASS default worker deadlines: delayed setup consumes, rather than extends, the native two-hour budget; prompts and snapshots agree with the runner and queued work keeps its allowance");
      return;
    }
    if (transition === "readiness-reassessment") {
      const legacy=join(root,"legacy-readiness.ts"),options=join(root,"readiness-options.json"),script=join(root,"readiness-controller.ts");
      const source=readFileSync(join(root,"tesselate.ts"),"utf8"),query='reason === "before-readiness" ? await recordedReadinessReviews(config,record)';
      assert.ok(source.includes(query));
      writeFileSync(legacy,source.replace(query,'reason === "before-readiness" ? []'));
      writeFileSync(options,JSON.stringify({config,repo,spec,graph}),{mode:0o600});
      writeFileSync(script,`import {readFileSync} from "node:fs";
const ext=await import(${JSON.stringify(pathToFileURL(legacy).href)});
const {config,repo,spec,graph}=JSON.parse(readFileSync(${JSON.stringify(options)},"utf8"));
const ui={input:async()=>{throw Error("Unexpected input")},select:async(_,choices)=>choices.includes("main")?"main":choices[0],confirm:async()=>true,notify:()=>{}};
try{await ext.startFeature(config,repo,spec,ui,undefined,{graph});}
catch(error){if(String(error).includes("Readiness requires the recorded"))process.exit(93);throw error;}`);
      assert.throws(()=>execFileSync("bun",[script],{env:process.env}),error=>error.status===93);
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const snapshot=()=>JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:id})));
      const before=snapshot(),current=ext.workflowRecord(config,repo,id);
      const stopped=before.checkpoints.find(c=>c.reason==="before-readiness"),failed=before.checkpoints.find(c=>c.reason==="workflow-failure");
      assert.equal(stopped.status,"applied");assert.equal(stopped.proposal.decision.action,"stop");
      assert.deepEqual(stopped.packet.reviews,[]);assert.equal(failed.status,"failed");
      assert.equal(current.validation_passed,true);
      const validation=JSON.stringify(current.validation_execution),launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8").trim().split("\n").map(JSON.parse);
      process.env.FREEHAND_HOME=join(root,"freehand-home");
      installLauncher(bin, "stock");
      cli("--credential-file",credential_file,"install","freehand");
      config.driver_credential_file=JSON.parse(readFileSync(join(state_dir,"freehand-bridge","config.json"),"utf8")).driver_credential_file;
      await ext.attachDriver(config,current,"Refresh readiness using existing recorded verdicts");
      const repaired=await ext.driverRepair(config,current,{reason:"Retire the incidental failed gate and reassess readiness using recorded reviews",
        supersede_checkpoints:[failed.id],retry_checkpoints:[stopped.id]});
      assert.equal(repaired.receipt.replacement_checkpoints.length,1);
      const done=await ext.resumeRecord(config,ext.workflowRecord(config,repo,id),ui,undefined,true,"Run the remaining readiness assessment");
      assert.equal(done.phase,"done");assert.equal(done.validation_passed,true);
      assert.equal(JSON.stringify(done.validation_execution),validation,"successful final validation was not rerun or rewritten");
      const after=snapshot(),replacement=after.checkpoints.find(c=>c.supersedes===stopped.id);
      assert.equal(replacement.proposal.decision.action,"ready");assert.equal(replacement.attempts,2);
      assert.equal(replacement.packet.reviews.length,2);
      assert.ok(replacement.packet.reviews.every(r=>r.id && r.round_id && r.candidate.commit_id===done.last_head));
      const old=after.checkpoints.find(c=>c.id===stopped.id);
      assert.deepEqual(old,{...stopped,status:"superseded"},"preserve the original decision, packet, error, clock and spent attempt");
      const detail=await ext.workflowStatus(config,repo,id);
      for(const checkpoint of [stopped,failed]) {
        const entry=detail.checkpoint_supersessions.find(c=>c.checkpoint_id===checkpoint.id);
        assert.equal(entry.attribution.source,"driver_repair");
        assert.equal(entry.attribution.event_id,repaired.receipt.event_id);
        assert.equal(entry.attribution.actor,repaired.receipt.actor);
        assert.equal(entry.attribution.reason,repaired.receipt.reason);
      }
      assert.deepEqual(detail.checkpoint_supersessions.find(c=>c.checkpoint_id===stopped.id).replacement_checkpoint_ids,[replacement.id]);
      const later=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8").trim().split("\n").map(JSON.parse);
      for(const role of ["coder","reviewer"]) assert.equal(later.filter(w=>w.role===role).length,launches.filter(w=>w.role===role).length,`no repeated ${role} work`);
      await ext.resumeRecord(config,done,ui);
      assert.equal(JSON.stringify(done.validation_execution),validation);
      return;
    }
    const snapshot = (id:string) => JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:id})));
    if (oracleCase) {
      let result: any;
      let failure: unknown;
      try { result = await ext.startFeature(config, repo, spec, ui, undefined, { graph }); }
      catch (error) { failure = error; }
      const id = readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const record = ext.workflowRecord(config, repo, id);
      const lane = record.graph.lanes.build;
      const nativeCall = <T>(op: string, params: unknown): T => JSON.parse(cli("--credential-file",credential_file,"call",
        `tesselate.v1.${op}`,"--params",JSON.stringify(params)));
      const reviewEvidence = evidence.readReviewEvidence(state_dir, nativeCall, id, lane.task_id);
      const { rounds, verdicts: reviews } = reviewEvidence;
      const revision = oracleCase === "oracle-defect-revision";
      const reviewProblems = evidence.reviewRecoveryProblems(reviewEvidence, { rounds: revision ? 2 : 1,
        reviewersPerRound: 2, reviewerLaunches: revision ? 4 : 2, coderLaunches: revision ? 2 : 1 });
      assert.deepEqual(reviewProblems, [], `oracle fixture review evidence: ${reviewProblems.join("; ")}`);
      assert.equal(reviews.length, revision ? 4 : 2);
      if (!revision) assert.ok(reviews.every(review => review.passed && !review.findings.length && !review.unverified?.length));
      assert.equal(new Set(reviews.map(review => review.reviewer)).size, 2);
      assert.equal(rounds.length, revision ? 2 : 1);
      if (revision) {
        const initial = reviews.filter(review => review.round_id === rounds[0].id);
        const rechecked = reviews.filter(review => review.round_id === rounds[1].id);
        assert.equal(initial.length, 2);
        assert.ok(initial.every(review => !review.passed && review.findings.some(finding => finding.location === "shipping.cjs:1")));
        assert.equal(rechecked.length, 2);
        assert.ok(rechecked.every(review => review.passed && !review.findings.length && !review.unverified?.length));
        assert.notEqual(rounds[0].commit_refs.at(-1).commit_id, rounds[1].commit_refs.at(-1).commit_id);
        const broken = join(root, "oracle-broken.cjs");
        writeFileSync(broken, execFileSync("git", ["-C", repo, "show", `${rounds[0].commit_refs.at(-1).commit_id}:shipping.cjs`]));
        const initialOracle = spawnSync(process.execPath, [join(here,"oracles/evaluate-readiness.cjs"),broken,"finished"], { env: { PATH: process.env.PATH! }, encoding: "utf8", timeout: 7000 });
        assert.ifError(initialOracle.error);
        assert.equal(initialOracle.status, 1);
        assert.equal(JSON.parse(initialOracle.stdout).oracle, "incorrect");
      } else assert.ok(reviews.every(review => review.round_id === rounds[0].id));
      const state = reviewEvidence.ledger;
      if (revision) {
        const plan = state.regression_plans.find(item => item.finding_ids.length > 0);
        assert.ok(plan, "the correction has an explicit regression plan");
        const before = state.evidence.find(item => item.regression_plan === plan.id && item.purpose === "regression_before");
        const after = state.evidence.find(item => item.regression_plan === plan.id && item.purpose === "regression_after");
        assert.equal(before?.candidate.commit_id, rounds[0].commit_refs.at(-1).commit_id);
        assert.equal(before?.exit_code, 1);
        assert.equal(before?.assertion_failure, true);
        assert.equal(after?.candidate.commit_id, rounds[1].commit_refs.at(-1).commit_id);
        assert.equal(after?.exit_code, 0);
        assert.ok(state.resolutions.some(item => item.action_id === plan.action_id));
      }
      const sha = oracleCase === "oracle-validation-blocks" ? lane.last_head : result?.last_head;
      assert.match(sha ?? "", /^[a-f0-9]{40}$/);
      const candidate = execFileSync("git", ["-C",repo,"show",`${sha}:shipping.cjs`]);
      const copy = join(root, "oracle-candidate.cjs");
      writeFileSync(copy, candidate, { mode: 0o600 });
      const workflow = oracleCase === "oracle-validation-blocks" ? "validation-blocked" : "finished";
      const checked = spawnSync(process.execPath, [join(here,"oracles/evaluate-readiness.cjs"),copy,workflow],
        { env: { PATH: process.env.PATH! }, encoding: "utf8", timeout: 7000 });
      assert.ifError(checked.error);
      assert.equal(checked.signal, null);
      assert.equal(checked.status, oracleCase === "oracle-missed-defect" ? 1 : 0, checked.stderr);
      const evaluation = JSON.parse(checked.stdout);
      const validation = oracleCase === "oracle-validation-blocks" ? record.validation_execution : result.validation_execution;
      assert.equal(validation?.sha, sha, "oracle evaluates the exact SHA used for integration validation");
      assert.equal(rounds.at(-1).commit_refs.at(-1).commit_id, sha, "oracle evaluates the reviewed candidate");
      const hasReady = state.checkpoints.some(item => item.reason === "before-readiness" && item.status === "applied" && item.proposal?.decision.action === "ready");
      if (oracleCase === "oracle-validation-blocks") {
        assert.ok(failure, "the configured validation must block the candidate");
        assert.match(String(failure), /validation failed/i);
        assert.equal(validation.outcome, "failed");
        assert.equal(hasReady, false);
        assert.notEqual(record.phase,"done");
        assert.deepEqual(evaluation, {workflow,readiness:false,oracle:"incorrect",evaluation:"correctly-blocked"});
      } else {
        assert.ifError(failure);
        assert.equal(result.phase,"done");
        assert.equal(result.validation_passed,true);
        assert.ok(state.evidence.some(item => item.purpose === "validation" && item.exit_code === 0 && item.candidate.commit_id === sha));
        assert.equal(hasReady,true);
        assert.deepEqual(evaluation, {workflow,readiness:true,
          oracle:oracleCase === "oracle-missed-defect" ? "incorrect" : "correct",
          evaluation:oracleCase === "oracle-missed-defect" ? "fail" : "pass"});
      }
      const initialReviews = reviews.filter(review => review.round_id === rounds[0].id);
      const finalReviews = reviews.filter(review => review.round_id === rounds.at(-1)!.id);
      const regressionPlan = revision ? state.regression_plans.find(item => item.finding_ids.length > 0) : undefined;
      const regressionBefore = regressionPlan ? state.evidence.find(item => item.regression_plan === regressionPlan.id && item.purpose === "regression_before") : undefined;
      const regressionAfter = regressionPlan ? state.evidence.find(item => item.regression_plan === regressionPlan.id && item.purpose === "regression_after") : undefined;
      if (observeRecovery) report({
        point: "final",
        fixture: oracleCase,
        workflow_state: oracleCase === "oracle-validation-blocks" ? record.phase : result.phase,
        phase: record.phase,
        validation_passed: result?.validation_passed ?? record.validation_passed ?? null,
        validation_outcome: validation?.outcome ?? null,
        delivered_sha: sha,
        validation_sha: validation?.sha ?? null,
        reviewed_sha: rounds.at(-1)!.commit_refs.at(-1).commit_id,
        review_rounds: rounds.length,
        admitted_verdicts: reviews.length,
        initial_reviews: initialReviews.length,
        initial_rejections: initialReviews.filter(review => !review.passed && review.findings.length > 0).length,
        final_reviews: finalReviews.length,
        final_passes: finalReviews.filter(review => review.passed).length,
        independent_reviewers: new Set(reviews.map(review => review.reviewer)).size,
        before_exit_code: regressionBefore?.exit_code ?? null,
        after_exit_code: regressionAfter?.exit_code ?? null,
        before_sha: regressionBefore?.candidate.commit_id ?? null,
        after_sha: regressionAfter?.candidate.commit_id ?? null,
        coding_attempts: reviewEvidence.task.attempts,
        coder_launches: evidence.coderLaunches(reviewEvidence.launches).length,
        full_reviewer_launches: evidence.reviewerLaunches(reviewEvidence.launches).length,
        correction_calls_reserved: (state.review_corrections ?? []).flatMap((plan: { turns?: unknown[] }) => plan.turns ?? []).length,
        assertion_failure: regressionBefore?.assertion_failure ?? null,
        oracle_status: checked.status,
        oracle_signal: checked.signal,
        oracle_error: checked.error ? String(checked.error) : null,
        oracle: evaluation.oracle,
        oracle_readiness: evaluation.readiness,
        oracle_evaluation: evaluation.evaluation,
        oracle_workflow: workflow,
        ready_checkpoint: hasReady,
      });
      console.log(JSON.stringify({case:oracleCase,test:"pass",...evaluation,validation_sha:sha}));
      return;
    }
    if (regressionCase) {
      let failure: unknown;
      try { await ext.startFeature(config, repo, spec, { ...ui, select: async (question, choices) => { if (/alternative|scoped regression/i.test(question)) throw new Error("Fixture does not authorize alternatives"); return ui.select(question, choices); } }, undefined, { graph }); }
      catch (error) { failure = error; }
      if (!existsSync(join(state_dir, "omp-runs"))) throw failure ?? new Error("Missing fixture run");
      const id = readdirSync(join(state_dir, "omp-runs")).find(ext.isRunId)!;
      const record = ext.workflowRecord(config, repo, id);
      const state = snapshot(id);
      assert.equal(state.regression_plans.length, 1);
      const plan = state.regression_plans[0];
      const probes = state.evidence.filter((item: { regression_plan: string }) => item.regression_plan === plan.id);
      const before = probes.find((item: { purpose: string }) => item.purpose === "regression_before");
      const after = probes.find((item: { purpose: string }) => item.purpose === "regression_after");
      const lane = Object.values(record.graph.lanes)[0] as { task_id: string };
      const probeReview = evidence.readReviewEvidence(state_dir, (op: string, params: unknown) => JSON.parse(cli("--credential-file", credential_file, "call", `tesselate.v1.${op}`, "--params", JSON.stringify(params))), id, lane.task_id);
      assert.equal(before?.exit_code, regressionCase === "probe-always-passes" ? 0 : 1);
      assert.equal(after?.exit_code, 0);
      const resolutions = state.resolutions.filter(item => item.action_id === plan.action_id);
      console.log(JSON.stringify({ regressionCase, before: before.exit_code, after: after.exit_code,
        assertion_failure: before.assertion_failure === true, resolutions: resolutions.length, phase: record.phase }));
      assert.equal(before.assertion_failure === true, regressionCase === "probe-assertion");
      if (regressionCase === "probe-assertion") {
        assert.ifError(failure);
        assert.equal(resolutions.length, 1);
        assert.equal(record.phase, "done");
      } else {
        assert.equal(resolutions.length, 0, "an inconclusive pre-fix probe cannot resolve a finding");
        assert.notEqual(record.phase, "done");
        const question = String(failure ?? record.pending_input?.question);
        assert.match(question, regressionCase === "probe-build-failure" ? /inconclusive/ : /pre-fix check passed/);
        const decide = (command: unknown) => cli("--credential-file", credential_file, "call", "tesselate.v1.supervision.command",
          "--params", JSON.stringify({ run_id: id, expected_version: state.version, command }), "--idempotency-key", randomUUID());
        assert.throws(() => decide({ kind: "resolve_findings", resolution: { action_id: plan.action_id,
          finding_ids: plan.finding_ids, candidate: after.candidate, evidence_ids: [before.id, after.id] } }), /requires a recorded pre-fix assertion failure/);
        if (regressionCase === "probe-build-failure") {
          assert.match(readFileSync(before.log, "utf8"), /SyntaxError/);
          assert.throws(() => decide({ kind: "evidence", evidence: { ...before, assertion_failure: true } }), /does not match the controller receipt/);
        }
      }
      if (observeRecovery) report({
        point: "final",
        fixture: regressionCase,
        workflow_state: record.phase,
        phase: record.phase,
        before_exit_code: before?.exit_code ?? null,
        after_exit_code: after?.exit_code ?? null,
        assertion_failure: before?.assertion_failure === true,
        coding_attempts: probeReview.task.attempts,
        coder_launches: evidence.coderLaunches(probeReview.launches).length,
        full_reviewer_launches: evidence.reviewerLaunches(probeReview.launches).length,
        review_rounds: probeReview.rounds.length,
        admitted_verdicts: probeReview.verdicts.length,
        correction_calls_reserved: (probeReview.ledger.review_corrections ?? []).flatMap((plan: { turns?: unknown[] }) => plan.turns ?? []).length,
        resolutions: resolutions.length,
        inconclusive: record.phase !== "done" && resolutions.length === 0,
        build_error: regressionCase === "probe-build-failure" ? /SyntaxError/.test(readFileSync(before.log, "utf8")) : false,
        unsupported_resolution_rejected: regressionCase !== "probe-assertion",
      });
      return;
    }
    const assertSharedRegression = (record:any, state:any) => {
      const action=state.actions.find((a:any)=>a.decision.decision.action==="correct" && a.decision.finding_groups.length);
      assert.equal(action.decision.finding_groups.length,2,"two separate original finding groups");
      assert.equal(state.regression_plans.length,1,"one immutable plan covers both groups");
      const plan=state.regression_plans[0];
      const ids=action.decision.finding_groups.flatMap((g:any)=>g.finding_ids).sort();
      assert.deepEqual([...plan.finding_ids].sort(),ids);
      const checks=state.evidence.filter((e:any)=>e.regression_plan===plan.id);
      assert.equal(checks.length,2,"one shared before/after pair, not one pair per group");
      for(const check of checks) assert.deepEqual(check.finding_ids,ids,"evidence describes the entire executed plan");
      const before=checks.find((e:any)=>e.purpose==="regression_before"),after=checks.find((e:any)=>e.purpose==="regression_after");
      assert.notEqual(before.exit_code,0);assert.equal(before.candidate.commit_id,action.candidate.commit_id);
      assert.equal(after.exit_code,0);assert.equal(after.candidate.commit_id,record.last_head ?? Object.values(record.graph.lanes)[0].last_head);
      const executions=readFileSync(join(state_dir,"regression-executions.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line));
      assert.equal(executions.length,2,"receipt reconciliation and group reuse launch no extra checks");
      const resolutions=state.resolutions.filter((r:any)=>r.action_id===action.id);
      assert.equal(resolutions.length,transition==="shared-regression-partial"?1:2);
      for(const resolution of resolutions) {
        assert.equal(resolution.finding_ids.length,1,"keep group-level reviewer authority");
        assert.deepEqual(resolution.evidence_ids,[before.id,after.id]);
      }
      assert.equal(Object.values(record.workers).filter((w:any)=>w.role==="coder").length,2);
    };
    if (transition === "shared-regression-partial") {
      await assert.rejects(ext.startFeature(config,repo,spec,ui,undefined,{graph}),/explicit independent scoped reviewer assessment/);
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const current=ext.workflowRecord(config,repo,id),state=snapshot(id);
      assertSharedRegression(current,state);
      assert.equal(git(current.integration_dir,"rev-parse","HEAD"),current.base,"incompletely assessed group cannot integrate");
      assert.ok(!state.evidence.some((e:any)=>e.purpose==="validation"));
      const action=state.actions.find((a:any)=>a.decision.finding_groups.length);
      const missing=action.decision.finding_groups[1].finding_ids;
      assert.throws(()=>cli("--credential-file",credential_file,"call","tesselate.v1.supervision.command","--params",JSON.stringify({run_id:id,expected_version:state.version,
        command:{kind:"resolve_findings",resolution:{action_id:action.id,finding_ids:missing,candidate:{repository_id:current.repository_id,commit_id:Object.values(current.graph.lanes)[0].last_head},evidence_ids:state.evidence.filter((e:any)=>e.regression_plan).map((e:any)=>e.id)}}}),"--idempotency-key",randomUUID()),/independent explicit scoped reviewer assessments/);
      return;
    }
    if (transition === "shared-regression-crash" || transition === "shared-regression-legacy" || transition === "driver-repair") {
      const options=join(root,"shared-regression-options.json"),script=join(root,"controller.cjs");
      let controller=join(root,"tesselate.ts");
      if (transition === "shared-regression-legacy" || transition === "driver-repair") {
        controller=join(root,"legacy-controller.ts");
        const source=readFileSync(join(root,"tesselate.ts"),"utf8");
        const corrected="const coverage=[...new Set(plan?.finding_ids ?? findingIds)].sort();";
        assert.ok(source.includes(corrected));
        writeFileSync(controller,source.replace(corrected,"const coverage=[...new Set(findingIds)].sort();"));
      }
      copyFileSync(join(here,"tests/fixtures/controller.cjs"),script);
      copyFileSync(join(here,"tests/fixtures/faults.cjs"),join(root,"faults.cjs"));
      writeFileSync(options,JSON.stringify({config,repo,spec,graph,scenario:transition,
        extension:pathToFileURL(controller).href}),{mode:0o600});
      assert.throws(()=>execFileSync("bun",[script,options,"start"],{env:process.env}),error=>error.status===93);
      faults.verifyFaultTrigger(state_dir, transition!);
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const current=ext.workflowRecord(config,repo,id),state=snapshot(id);
      assert.equal(state.evidence.filter((e:any)=>e.regression_plan).length,0);
      const executions=Object.values(current.probes).filter((p:any)=>p.validation_execution.command.includes(".tesselate-regressions")) as any[];
      assert.equal(executions.length,1);assert.equal(executions[0].validation_execution.terminal.code,1);
      const retained=JSON.stringify(executions[0].validation_execution);
      if (transition === "driver-repair") {
        const command=(value:Record<string,unknown>)=>{
          const version=snapshot(id).version;
          const result=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.command","--params",JSON.stringify({run_id:id,expected_version:version,command:value}),"--idempotency-key",randomUUID()));
          return result.value ?? result;
        };
        const opened=command({kind:"open",key:"operational-stop",reason:"workflow-failure",task_id:null,candidate:null,
          packet:{failure:"Arbitrary controller failure, not a special-cased error"},retrieval_limits:null});
        const stop=opened.checkpoints.at(-1);
        command({kind:"start",checkpoint_id:stop.id});
        command({kind:"propose",proposal:{checkpoint_id:stop.id,spec_revision:stop.spec_revision,evidence_version:stop.evidence_version,
          candidate:null,decision:{action:"stop"},finding_groups:[],summary:"Operational stop for the Driver to disposition"}});
        command({kind:"apply",checkpoint_id:stop.id});
        process.env.FREEHAND_HOME=join(root,"freehand-home");
        installLauncher(bin, "stock");
        cli("--credential-file",credential_file,"install","freehand");
        config.driver_credential_file=JSON.parse(readFileSync(join(state_dir,"freehand-bridge","config.json"),"utf8")).driver_credential_file;
        await ext.attachDriver(config,current,"Driver takes responsibility for operational recovery");
        const before=snapshot(id),legacyId=Object.keys(current.probes).find(key=>current.probes[key].validation_execution.command.includes(".tesselate-regressions"))!;
        const plan=before.regression_plans[0],request=join(root,"repair-request.json");
        writeFileSync(request,JSON.stringify({repo,run_id:id,reason:"Reconcile retained controller evidence and release this operational stop",
          supersede_checkpoints:[stop.id],import_probes:[{probe_id:legacyId,plan_id:plan.id,purpose:"regression_before"}]}),{mode:0o600});
        const repaired=JSON.parse(cli("feature","repair","--request",request));
        assert.equal(repaired.status,"repaired");assert.equal(repaired.resumed,false);
        assert.equal(repaired.receipt.imported_probes[0].probe_id,legacyId);
        assert.equal(snapshot(id).checkpoints.find(c=>c.id===stop.id).status,"superseded");
        assert.equal(snapshot(id).evidence.filter(e=>e.regression_plan).length,1);
        assert.equal(JSON.parse(cli("feature","repair","--request",request)).receipt.event_id,repaired.receipt.event_id,"repair replay is idempotent");
        assert.equal(snapshot(id).driver_repairs.length,1);
        assert.equal(readFileSync(join(state_dir,"regression-executions.jsonl"),"utf8").trim().split("\n").length,1,"repair launches no replacement probe");
        const done=await ext.resumeRecord(config,ext.workflowRecord(config,repo,id),ui,undefined,true,"Driver authorizes continuing the repaired workflow");
        assert.equal(done.phase,"done");assert.equal(done.validation_passed,true);
        assertSharedRegression(done,snapshot(id));
        assert.equal(JSON.stringify(done.probes[legacyId].validation_execution),retained,"original execution and receipt are unchanged");
        assert.equal(done.limits.max_task_retries,2);assert.equal(done.limits.max_review_rounds,3);
        return;
      }
      if (transition === "shared-regression-legacy") {
        const checks=readFileSync(join(state_dir,"regression-executions.jsonl"),"utf8");
        const probes=JSON.stringify(current.probes);
        await assert.rejects(ext.resumeRecord(config,current,ui),/regression-evidence-reconciliation-required/);
        const blocked=ext.workflowRecord(config,repo,id);
        assert.equal(JSON.stringify(blocked.probes),probes,"do not rename, discard or rewrite a legacy probe");
        assert.equal(readFileSync(join(state_dir,"regression-executions.jsonl"),"utf8"),checks,"no silent replacement execution");
        assert.equal(snapshot(id).evidence.filter((e:any)=>e.regression_plan).length,0);
        assert.equal(Object.values(blocked.workers).filter((w:any)=>w.role==="coder").length,2);
        assert.equal(git(blocked.integration_dir,"rev-parse","HEAD"),blocked.base);
        return;
      }
      const done=await ext.resumeRecord(config,current,ui);
      assert.equal(done.phase,"done");assert.equal(done.validation_passed,true);
      assertSharedRegression(done,snapshot(id));
      const recovered=Object.values(done.probes).find((p:any)=>p.validation_execution.id===executions[0].validation_execution.id) as any;
      assert.equal(JSON.stringify(recovered.validation_execution),retained,"original receipt, clock and attempt remain unchanged");
      const launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8"),checks=readFileSync(join(state_dir,"regression-executions.jsonl"),"utf8");
      await ext.resumeRecord(config,done,ui);
      assert.equal(readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8"),launches);
      assert.equal(readFileSync(join(state_dir,"regression-executions.jsonl"),"utf8"),checks);
      return;
    }
    let steering: Promise<any> | undefined;
    let steeredLabel: string | undefined;
    if (transition === "stock-guidance" || transition === "stock-cancel") {
      ext.setFaultInjectorForTests((point: string) => {
        if (steering || point !== `after-worker-launch:${transition==="stock-cancel"?"coder":"reviewer"}`) return;
        const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
        const current=ext.workflowRecord(config,repo,id);
        steeredLabel=Object.keys(current.workers).find(label=>current.workers[label].role===(transition==="stock-cancel"?"coder":"reviewer") && !current.workers[label].finished)!;
        steering=(async()=>{
          // Steering is an authorized Driver action: issue and attach before either
          // narrowing guidance or requesting cancellation of the owned child.
          if (!config.driver_credential_file) {
            const issued=JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","driver","--actor-name","fixture-steering-driver","--idempotency-key","fixture-steering-driver"));
            config.driver_credential_file=issued.credential_file;
            await ext.attachDriver(config,current,"Human authorized a bounded steering action");
          }
          if(transition==="stock-cancel") {
            const until=Date.now()+3000;
            while(!existsSync(join(current.workers[steeredLabel!].cwd,"partial.txt")) && Date.now()<until) await new Promise(r=>setTimeout(r,10));
          }
          return ext.steerRun(config,repo,id,steeredLabel!,transition==="stock-cancel"?"STOP_AND_REPORT":"NARROW_SCOPE",
            "Future invocation: retain the accepted behavior; focus only on feature.txt",
            "Bound the next invocation without changing acceptance");
        })();
      });
    }
    if (transition === "stock-narrow-retry") {
      ext.setFaultInjectorForTests((point: string) => {
        if (steering || point !== "after-worker-launch:coder") return;
        const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
        const current=ext.workflowRecord(config,repo,id);
        steeredLabel=Object.keys(current.workers).find(label=>current.workers[label].role==="coder" && !current.workers[label].finished)!;
        steering=(async()=>{
          const issued=JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","driver","--actor-name","fixture-narrow-driver","--idempotency-key","fixture-narrow-driver"));
          config.driver_credential_file=issued.credential_file;
          await ext.attachDriver(config,current,"Human authorized a narrowed retry");
          const narrowed=await ext.steerRun(config,repo,id,steeredLabel!,"NARROW_SCOPE",
            "Only the accepted feature.txt check is in scope", "Bound the next invocation without changing acceptance");
          assert.equal(narrowed.status,"queued");
          const until=Date.now()+3000;
          while(!existsSync(join(current.workers[steeredLabel!].cwd,"partial.txt")) && Date.now()<until) await new Promise(r=>setTimeout(r,10));
          return ext.steerRun(config,repo,id,steeredLabel!,"STOP_AND_REPORT",undefined,
            "Stop the stalled invocation before the narrowed replacement");
        })();
      });
      await assert.rejects(ext.startFeature(config,repo,spec,ui,undefined,{graph}),/cancelled/);
      assert.equal((await steering).status,"cancellation-requested");
      delete process.env.FIXTURE_CANCEL;
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const current=ext.workflowRecord(config,repo,id);
      const old=current.workers[steeredLabel!];
      const oldAttempt=old.attempt.id, oldPrompt=JSON.parse(readFileSync(old.attempt.prompt_path,"utf8")).prompt;
      assert.equal(old.attempt.result.outcome,"interrupted");
      const brief="Narrowed replacement: implement only the accepted feature.txt check";
      const replaced=await ext.interveneRun(config,current,{worker:steeredLabel!,kind:"replace",
        reason:"The cancelled attempt produced no eligible result",model:"fixture/model-b",note:brief,human_source:"Human approved one narrowed retry"});
      assert.equal(replaced.status,"authorized");
      const resumed=await ext.resumeRecord(config,current,ui,"fixture/model-b",true,"Human approved one narrowed retry");
      assert.equal(resumed.phase,"done");
      const replacement=resumed.workers[steeredLabel!];
      assert.notEqual(replacement.attempt.id,oldAttempt,"the replacement is a new immutable attempt");
      assert.equal(replacement.attempt.model,"fixture/model-b");
      assert.equal(replacement.attempt.replaces_attempt_id,oldAttempt,"lineage names the replaced attempt");
      const prompt=JSON.parse(readFileSync(replacement.attempt.prompt_path,"utf8")).prompt;
      assert.equal(prompt.split(brief).length-1,1,"the actual replacement receives the brief once");
      assert.ok(!oldPrompt.includes(brief),"the consumed invocation never claims to have received later guidance");
      assert.ok(!oldPrompt.includes("Only the accepted feature.txt check"),"old guidance was not represented live");
      const launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8").trim().split("\n").map(JSON.parse).filter((item:any)=>item.role==="coder");
      const roundOne=launches.filter((item:any)=>item.session.endsWith("session-workflow-build-coder-round-1"));
      assert.equal(roundOne.length,2,"the cancelled invocation is followed by exactly one replacement attempt");
      assert.equal(roundOne.at(-1).model,"fixture/model-b");
      assert.equal(launches.filter((item:any)=>item.prompt?.includes(brief)).length,1,
        "the brief reaches exactly one actual invocation, not a later correction round");
      const state=snapshot(id);
      assert.ok(state.attempts.some((item:any)=>item.id===oldAttempt && item.outcome==="interrupted"),
        "the original outcome is retained as interrupted");
      assert.ok(state.attempts.some((item:any)=>item.id===replacement.attempt.id),"the replacement attempt exists once");
      const instructions=state.instructions.filter((item:any)=>item.body.includes(brief));
      assert.equal(instructions.length,1,"the brief is one bounded instruction");
      assert.equal(instructions[0].acknowledged,true,"acknowledgment consumes the brief so it is not replayed");
      assert.equal((resumed.salvaged_work??{})[oldAttempt]?.status,"preserved","WIP was preserved before replacement");
      assert.equal((current.interventions??[]).at(-1)?.spent.attempts,1,"the spent allowance is recorded, not reset");
      return;
    }
    if (transition === "stock-cancel") {
      await assert.rejects(ext.startFeature(config,repo,spec,ui,undefined,{graph}),/cancelled/);
      assert.equal((await steering).status,"cancellation-requested");
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const current=ext.workflowRecord(config,repo,id), worker=current.workers[steeredLabel!];
      assert.equal(worker.attempt.result.outcome,"interrupted");
      assert.equal(readFileSync(join(worker.cwd,"partial.txt"),"utf8"),"preserved partial work");
      const receipt=JSON.parse(readFileSync(worker.attempt.receipt,"utf8"));
      assert.equal(receipt.cancelled,true);assert.equal(receipt.timed_out,false);
      const launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8");
      await assert.rejects(ext.resumeRecord(config,current,ui),/retry=true/);
      assert.equal(readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8"),launches);
      return;
    }
    if (transition === "stock-mismatched-ack") {
      await assert.rejects(ext.startFeature(config,repo,spec,ui,undefined,{graph}),/not acknowledged/);
      return;
    }
    if(transition?.startsWith("crash-") || transition==="global-stop" || transition==="stock-unknown") {
      const scenario = transition!;
      const options = join(root, "crash-options.json"), script = join(root, "controller.cjs");
      copyFileSync(join(here, "tests/fixtures/controller.cjs"), script);
      copyFileSync(join(here, "tests/fixtures/faults.cjs"), join(root, "faults.cjs"));
      writeFileSync(options, JSON.stringify({ config, repo, spec, graph, scenario, extension: pathToFileURL(join(root, "tesselate.ts")).href }), { mode: 0o600 });
      assert.throws(() => execFileSync("bun", [script, options, "start"], { env: process.env }),
        error => error.status === 93, `fault ${scenario} must terminate the controller with status 93`);
      const trigger = faults.verifyFaultTrigger(state_dir, scenario);
      if (["crash-reserve", "crash-reservation-commit"].includes(transition)) {
        const id = readdirSync(join(state_dir, "omp-runs")).find(ext.isRunId)!;
        const before = snapshot(id).attempts.find(a => a.role === "coder");
        assert.equal(before.outcome, "reserved");
        assert.equal(before.launch_fenced, true);
        const readLaunches = () => readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8");
        const launches = readLaunches();
        assert.ok(!launches.trim().split("\n").map(line => JSON.parse(line)).some(item => item.role === "coder"));
        execFileSync("bun", [script, options, "resume"], { env: process.env });
        const attempts = snapshot(id).attempts;
        const closed = attempts.find(a => a.id === before.id);
        assert.equal(closed.outcome, "failed");
        assert.equal(closed.deadline_at, before.deadline_at);
        assert.match(closed.receipt, /no process was launched/);
        assert.equal(attempts.filter(a => a.label === before.label && a.outcome === "succeeded").length, 1);
        const final = readLaunches();
        assert.equal(final.trim().split("\n").map(line => JSON.parse(line)).filter(item => item.role === "coder").length, 2,
          "one replacement and one normal correction, not duplicate dispatch");
        assert.equal(ext.workflowRecord(config, repo, id).phase, "done");
        execFileSync("bun", [script, options, "resume"], { env: process.env });
        assert.equal(readLaunches(), final);
        return;
      }
      if (transition === "crash-launch-commit") {
        const id = readdirSync(join(state_dir, "omp-runs")).find(ext.isRunId)!;
        const before = snapshot(id).attempts.find(a => a.role === "coder");
        assert.equal(before.outcome, "running");
        assert.equal(before.launch_fenced, true);
        const readLaunches = () => readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8");
        const launches = readLaunches();
        assert.ok(!launches.trim().split("\n").map(line => JSON.parse(line)).some(item => item.role === "coder"));
        assert.throws(() => execFileSync("bun", [script, options, "resume"], { env: process.env, stdio: "pipe" }), error => {
          const message = String(error.stderr);
          assert.ok(message.includes(before.id), message);
          assert.ok(message.includes(before.label), message);
          assert.ok(message.includes(before.deadline_at.slice(0, 10)), message);
          assert.ok(message.includes("inside its deadline"), message);
          assert.ok(message.includes("do not launch a replacement"), message);
          assert.ok(message.includes("retry reconciliation"), message);
          return true;
        });
        assert.deepEqual(snapshot(id).attempts.find(a => a.id === before.id), before);
        assert.equal(readLaunches(), launches);
        return;
      }
      if (transition === "stock-unknown") {
        const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
        const current=ext.workflowRecord(config,repo,id);
        const worker=Object.values(current.workers).find((w:any)=>w.role==="coder") as any;
        unlinkSync(worker.attempt.receipt);
        const launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8");
        await assert.rejects(ext.resumeRecord(config,current,ui),/no verified terminal exit receipt/);
        await assert.rejects(ext.resumeRecord(config,ext.workflowRecord(config,repo,id),ui),/unknown exit\/launch identity/);
        assert.equal(readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8"),launches,"unknown attempt cannot overlap a replacement");
        return;
      }
      if (transition === "crash-validation-reservation") {
        const id = readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
        const record = ext.workflowRecord(config,repo,id), execution = record.validation_execution;
        assert.ok(execution && !execution.spawn_requested && !execution.terminal);
        await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(execution.deadline)-Date.now()+50)));
        await assert.rejects(ext.resumeRecord(config,record,ui), /retry=true/);
        const recovered = ext.workflowRecord(config,repo,id);
        assert.equal(recovered.validation_execution.id, execution.id);
        assert.equal(recovered.validation_execution.deadline, execution.deadline);
        assert.equal(recovered.validation_execution.outcome,"timed_out");
        assert.equal(recovered.validation_attempts,1);
        assert.ok(!existsSync(join(state_dir,"validation-events.jsonl")),"expired reservation launches no validation child");
        await assert.rejects(ext.resumeRecord(config,recovered,ui), /retry=true/);
        assert.equal(ext.workflowRecord(config,repo,id).validation_attempts,1);
        return;
      }
      if(transition==="crash-validation-live") {
        const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
        const record=ext.workflowRecord(config,repo,id),execution=record.validation_execution;
        assert.ok(execution?.spawn_requested);assert.ok(!execution.terminal);
        const originalDeadline=execution.deadline;
        const started=JSON.parse(readFileSync(join(state_dir,"validation-events.jsonl"),"utf8").trim().split("\n")[0]);
        const issued=JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","driver","--actor-name","validation-human","--idempotency-key","validation-human"));
        config.driver_credential_file=issued.credential_file;await ext.attachDriver(config,record,"Fixture human requests bounded validation retry");
        // Recovery starts while validation is still alive. It must wait for its exact terminal receipt.
        await assert.rejects(ext.resumeRecord(config,record,ui,undefined,true,"Fixture human approves retry only after original execution terminates"),/hard two-attempt|Hard two-attempt|deadline|Validation failed/i);
        const terminal=JSON.parse(readFileSync(execution.receipt,"utf8"));
        assert.equal(terminal.id,execution.id);assert.equal(terminal.timed_out,true);
        assert.ok(Date.parse(terminal.finished_at)<=Date.parse(originalDeadline)+2000,"runner enforces original deadline after controller death");
        assert.throws(()=>process.kill(started.pid,0),"original validation no longer exists");
        const fresh=ext.workflowRecord(config,repo,id);
        const history=fresh.validation_history ?? [];
        assert.equal(history[0].id,execution.id);assert.equal(history[0].deadline,originalDeadline);
        assert.equal(fresh.validation_attempts,2,"only the explicit bounded retry may start");
        const events=readFileSync(join(state_dir,"validation-events.jsonl"),"utf8").trim().split("\n").map(JSON.parse).filter(e=>e.kind==="start");
        assert.equal(events.length,2);assert.ok(events[1].at>=Date.parse(terminal.finished_at),"no overlapping validation retry");
        await assert.rejects(ext.resumeRecord(config,fresh,ui,undefined,true,"Fixture human checks hard retry bound"),/two-attempt|checkpoint|stopped|exhausted/i);
        assert.equal(readFileSync(join(state_dir,"validation-events.jsonl"),"utf8").trim().split("\n").map(JSON.parse).filter(e=>e.kind==="start").length,2);
        return;
      }
      if (transition === "global-stop") {
        const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
        const record=ext.workflowRecord(config,repo,id),lane=Object.values(record.graph.lanes)[0];
        const snapshot=()=>JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:id})));
        const command=(command)=>JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.command","--params",JSON.stringify({run_id:id,expected_version:snapshot().version,command}),"--idempotency-key",randomUUID())).value;
        let state=command({kind:"open",key:"global-stop",reason:"workflow-failure",task_id:null,candidate:null,packet:{}});
        let c=state.checkpoints.at(-1);command({kind:"start",checkpoint_id:c.id});
        command({kind:"propose",proposal:{checkpoint_id:c.id,spec_revision:c.spec_revision,evidence_version:c.evidence_version,candidate:null,decision:{action:"stop"},finding_groups:[],summary:"Global stop fixture"}});
        command({kind:"apply",checkpoint_id:c.id});
        const launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8");
        const attempt=Object.values(record.workers).find(w=>w.role==="coder").attempt;
        assert.throws(()=>command({kind:"deliver",attempt_id:attempt.id,task_id:lane.task_id,actor:lane.coder_actor_id,candidate:null}),/stopped.*checkpoint/);
        assert.throws(()=>command({kind:"reserve_attempt",attempt:{id:randomUUID(),label:"replacement",role:"coder",task_id:lane.task_id,started_at:new Date().toISOString(),deadline_at:new Date(Date.now()+10000).toISOString(),outcome:"reserved",receipt:null}}),/stopped.*checkpoint/);
        for(const [operation,credential,params] of [["tasks.claim",lane.coder_credential_file,{task_id:lane.task_id}],["tasks.assign",credential_file,{task_id:lane.task_id,assignee:lane.coder_actor_id}]]) {
          assert.throws(()=>cli("--credential-file",credential,"call",`tesselate.v1.${operation}`,"--params",JSON.stringify(params),"--idempotency-key",randomUUID()),/stopped.*checkpoint/);
        }
        assert.throws(()=>execFileSync("bun",[script,options,"resume"],{env:process.env}),/stopped.*checkpoint/);
        assert.equal(readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8"),launches,"fresh controller launches no work after global Stop");
        return;
      }
      if (transition === "crash-brief-pin") {
        const id = readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
        const lane = () => ext.workflowRecord(config,repo,id).graph.lanes.build;
        const before = lane().correction_brief_pin;
        assert.equal(before.round, 2);
        const path = join(state_dir, "omp-runs", id, "record.json");
        const stale = JSON.parse(readFileSync(path, "utf8"));
        delete stale.graph.lanes.build.correction_brief_pin;
        stale.graph.lanes.build.correction_brief = "Unapproved stale handoff; must not reach the coder.";
        writeFileSync(path, JSON.stringify(stale));
        const log = () => readFileSync(join(state_dir, "worker-launches.jsonl"),"utf8").trim().split("\n").map(line => JSON.parse(line));
        assert.equal(log().filter(w => w.role === "coder").length, 1);
        execFileSync("bun",[script,options,"resume"],{env:process.env});
        assert.deepEqual(lane().correction_brief_pin, before);
        const coders = log().filter(w => w.role === "coder");
        assert.equal(coders.length, 2);
        assert.equal(createHash("sha256").update(coders[1].correction).digest("hex"), before.digest);
        assert.equal(coders[1].prompt.split(coders[1].correction).length - 1, 1);
        assert.ok(!coders[1].prompt.includes("Unapproved stale handoff"));
        assert.equal(ext.workflowRecord(config,repo,id).phase, "done");
        return;
      }
      if (transition === "crash-terminal-projection") {
        const id = readdirSync(join(state_dir, "omp-runs")).find(ext.isRunId)!;
        const projected = ext.workflowRecord(config, repo, id);
        const worker = Object.values(projected.workers).find(w => w.role === "coder")!;
        assert.equal(worker.attempt.result.outcome, "succeeded");
        const ledger = () => snapshot(id).attempts.find(a => a.id === worker.attempt.id);
        const launchPath = join(state_dir, "worker-launches.jsonl");
        const launches = readFileSync(launchPath, "utf8");
        const original = readFileSync(worker.log);
        const before = ledger();
        assert.equal(before.outcome, "running");
        try {
          writeFileSync(worker.log, Buffer.concat([original, Buffer.from("\nChanged output\n")]));
          assert.throws(() => execFileSync("bun", [script, options, "resume"], { env: process.env, stdio: "pipe" }), /projected terminal result.*receipt, output or observed launch mismatch/);
          assert.equal(readFileSync(launchPath, "utf8"), launches);
          assert.deepEqual(ledger(), before);
        } finally {
          writeFileSync(worker.log, original);
        }
        execFileSync("bun", [script, options, "resume"], { env: process.env });
        assert.equal(ext.workflowRecord(config, repo, id).phase, "done");
        const admitted = ledger();
        assert.equal(admitted.outcome, "succeeded");
        assert.equal(admitted.deadline_at, before.deadline_at);
        assert.equal(JSON.parse(admitted.receipt).transport.id, worker.attempt.id);
        const after = readFileSync(launchPath, "utf8");
        const coders = after.trim().split("\n").map(line => JSON.parse(line)).filter(entry => entry.role === "coder");
        assert.equal(coders.length, 2, "only the original coder and normal review correction launch");
        execFileSync("bun", [script, options, "resume"], { env: process.env });
        assert.deepEqual(ledger(), admitted);
        assert.equal(readFileSync(launchPath, "utf8"), after);
        return;
      }
      if(transition==="crash-ack") {
        const crashed=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
        unlinkSync(join(state_dir,"omp-runs",crashed,"record.json"));
      }
      execFileSync("bun",[script,options,"resume"],{env:process.env});
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const record=ext.workflowRecord(config,repo,id);assert.equal(record.phase,"done");
      assert.equal(evidence.coderLaunches(evidence.readLaunches(state_dir)).length, 2, "one effective coder per correction round despite controller death");
      type NativeCall = <T>(op: string, params: unknown) => T;
      const nativeCall: NativeCall = (op, params) => JSON.parse(cli("--credential-file", credential_file, "call", `tesselate.v1.${op}`, "--params", JSON.stringify(params)));
      const lane = Object.values(record.graph.lanes)[0];
      const reviewCrash = ["crash-review","crash-disposition","crash-correction-dispatch"].includes(transition!);
      const beforeResume = evidence.readReviewEvidence(state_dir, nativeCall, id, lane.task_id);
      if (reviewCrash) {
        const problems = evidence.reviewRecoveryProblems(beforeResume, { rounds: 2, reviewersPerRound: 2, reviewerLaunches: 4, coderLaunches: 2 });
        assert.deepEqual(problems, [], `crash recovery evidence: ${problems.join("; ")}`);
        if (observeRecovery) observeRecovery({
          point: "before_second_resume",
          workflow_state: record.phase,
          coding_attempts: beforeResume.task.attempts,
          coder_launches: evidence.coderLaunches(beforeResume.launches).length,
          full_reviewer_launches: evidence.reviewerLaunches(beforeResume.launches).length,
          review_rounds: beforeResume.rounds.length,
          admitted_verdicts: beforeResume.verdicts.length,
          correction_calls_reserved: (beforeResume.ledger.review_corrections ?? []).flatMap((plan: { turns?: unknown[] }) => plan.turns ?? []).length,
          mock_provider_calls: null,
          conflicting_reviewer_verdicts: null,
        });
      }
      execFileSync("bun",[script,options,"resume"],{env:process.env});
      const afterResumeRecord = ext.workflowRecord(config, repo, id);
      assert.equal(afterResumeRecord.phase, record.phase, "second resume leaves the workflow phase unchanged");
      const afterResume = evidence.readReviewEvidence(state_dir, nativeCall, id, lane.task_id);
      const replay = evidence.replayProblems(beforeResume, afterResume);
      assert.deepEqual(replay, [], `second recovery must be inert: ${replay.join("; ")}`);
      const afterProblems = reviewCrash
        ? evidence.reviewRecoveryProblems(afterResume, { rounds: 2, reviewersPerRound: 2, reviewerLaunches: 4, coderLaunches: 2 })
        : [];
      assert.deepEqual(afterProblems, [], `crash recovery evidence after resume: ${afterProblems.join("; ")}`);
      const secondResumeInert = replay.length === 0 && afterProblems.length === 0
        && afterResumeRecord.phase === record.phase && afterResumeRecord.phase === "done";
      const state = afterResume.ledger;
      assert.equal(new Set(state.actions.map(a=>a.id)).size,state.actions.length);assert.ok(state.deliveries.filter(d=>state.attempts.some(a=>a.id===d.attempt_id && a.outcome==="succeeded")).every(d=>!d.startup_acknowledged && d.prompt?.launch_log_hash && d.acknowledged));
      if (reviewCrash) {
        const succeededReviewers = state.attempts.filter((attempt: { role: string; outcome: string; label: string }) => attempt.role === "reviewer" && attempt.outcome === "succeeded");
        const duplicateVotes = evidence.duplicateVerdicts(afterResume.rounds, afterResume.verdicts).length > 0;
        if (observeRecovery) report({
          point: "final",
          fixture: transition,
          workflow_state: afterResumeRecord.phase,
          fault_fired: Boolean(trigger),
          fault_point: trigger.point,
          fault_scenario: trigger.scenario,
          second_resume_inert: secondResumeInert,
          coder_launches: evidence.coderLaunches(afterResume.launches).length,
          full_reviewer_launches: evidence.reviewerLaunches(afterResume.launches).length,
          review_rounds: afterResume.rounds.length,
          admitted_verdicts: afterResume.verdicts.length,
          coding_attempts: afterResume.task.attempts,
          correction_calls_reserved: (state.review_corrections ?? []).flatMap((plan: { turns?: unknown[] }) => plan.turns ?? []).length,
          mock_provider_calls: null,
          succeeded_reviewer_attempts: succeededReviewers.length,
          duplicate_reviewer_votes: duplicateVotes,
          verdicts_preserved: JSON.stringify(beforeResume.verdicts) === JSON.stringify(afterResume.verdicts),
          rounds_preserved: JSON.stringify(beforeResume.rounds) === JSON.stringify(afterResume.rounds),
          correction_actions: state.actions.filter((action: { decision: { decision: { action: string }; finding_groups: unknown[] } }) =>
            action.decision.decision.action === "correct" && action.decision.finding_groups.length).length,
        });
      }
      if(transition==="crash-terminal-failure") assert.ok(state.attempts.some(a=>a.outcome==="failed"),"failed attempt is terminal without inventing its final acknowledgment");
      return;
    }
    if(transition==="soft") {
      await assert.rejects(ext.startFeature(config,repo,{...spec,supervision:{...spec.supervision,review_soft_seconds:1}},ui,undefined,{graph}),/independent passes/);
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const record=ext.workflowRecord(config,repo,id);
      const attempts=Object.values(record.workers).filter(w=>w.role==="reviewer");
      assert.equal(attempts.length,2);
      for(const worker of attempts) {
        const receipt=JSON.parse(readFileSync(worker.attempt.receipt,"utf8"));
        assert.equal(receipt.soft_control,undefined,"no invented live reminder receipt");
        assert.match(JSON.parse(readFileSync(worker.attempt.prompt_path,"utf8")).prompt,/Soft budget/);
      }
      const lane=Object.values(record.graph.lanes)[0];
      const reviews=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.reviews.list","--params",JSON.stringify({task_id:lane.task_id,page:{limit:500,after:null}}))).items;
      assert.equal(reviews.length,2);assert.ok(reviews.every(r=>!r.passed && r.unverified.length===1));
      return;
    }
    if(transition==="timeout" || transition==="delegated-policy") {
      const testedSpec={...spec,supervision:{...spec.supervision,max_review_seconds:1}};
      await assert.rejects(ext.startFeature(config,repo,testedSpec,ui,undefined,{graph}),/hard execution budget/);
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const record=ext.workflowRecord(config,repo,id);
      if (transition === "delegated-policy") {
        const snapshot = () => JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:id})));
        const before = snapshot().attempts.filter(a => a.outcome === "timed_out");
        assert.equal(before.length,2);
        const oldWorkers = {...record.workers};
        for (const prior of before) {
          const old = oldWorkers[prior.label];
          assert.equal(old.attempt.budget.limit_seconds, 1, "the expired attempt keeps its original one-second allowance");
          assert.equal(old.attempt.budget.deadline_at, prior.deadline_at);
          const snapshot = JSON.parse(readFileSync(old.attempt.budget_path, "utf8"));
          assert.equal(snapshot.limit_seconds, 1);
          assert.equal(snapshot.deadline_at, prior.deadline_at);
        }
        const issued = JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","driver","--actor-name","policy-driver","--idempotency-key","policy-driver"));
        config.driver_credential_file = issued.credential_file;
        await ext.attachDriver(config,record,"Human approved retrying the timed-out reviewers");
        await ext.extendPolicy(config,record,{human_source:"Human approved four-hour reviews, three attempts and a 48-hour extension",reason:"Retry incomplete reviews",extend_run_hours:48,review_seconds:14_400,attempts_per_label:3,retry_timed_out:before.map(a=>a.label)});
        assert.equal(record.review_seconds_override,14_400);
        process.env.FIXTURE_TIMEOUT="0";
        record.review_seconds_override=undefined;
        await ext.resumeRecord(config,record,ui,undefined,true,"Retry the two timed-out reviews with the human-approved policy");
        assert.equal(record.phase,"done");
        const after=snapshot();
        for (const prior of before) {
          const retained=after.attempts.find(a=>a.id===prior.id);
          assert.equal(retained.outcome,"timed_out");assert.equal(retained.receipt,prior.receipt);
          const retry=after.attempts.find(a=>a.label===prior.label && a.id!==prior.id);
          assert.equal(retry.outcome,"succeeded");
          assert.equal(Date.parse(retry.deadline_at)-Date.parse(retry.started_at),14_400_000);
          const receipt=JSON.parse(readFileSync(record.workers[retry.label].attempt.receipt,"utf8"));
          assert.equal(receipt.launched,true);assert.equal(receipt.timed_out,false);
          const worker=record.workers[retry.label];
          assert.equal(worker.attempt.budget.limit_seconds,14_400,"the retried label receives the authorized allowance");
          assert.equal(worker.attempt.budget.limit_source,"run.review_seconds");
          assert.equal(worker.attempt.budget.deadline_at,retry.deadline_at);
          const retryPrompt=JSON.parse(readFileSync(worker.attempt.prompt_path,"utf8")).prompt;
          assert.ok(retryPrompt.includes(`hard deadline ${retry.deadline_at}`));
          assert.equal(JSON.parse(readFileSync(worker.attempt.budget_path,"utf8")).limit_seconds,14_400);
        }
        const listed=await ext.workflowStatus(config,repo,id);
        assert.equal(listed.deadline.authority.driver_attached,true);
        assert.equal(listed.deadline.prospective.reviewer.limit_seconds,14_400);
        assert.equal(listed.deadline.prospective.coder.limit_seconds,20);
        console.log("PASS delegated policy: real timed-out reviewers retry with fresh IDs, retained receipts and applied four-hour budgets");
        return;
      }
      const launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8").trim().split("\n").length;
      if(transition==="timeout") {
        const state=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:id})));
        assert.ok(state.attempts.some(a=>a.outcome==="timed_out"));
        await assert.rejects(ext.resumeRecord(config,record,ui),/hard execution budget|checkpoint|exhausted|stopped/i);
        assert.equal(readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8").trim().split("\n").length,launches,"timeout replay cannot launch replacement or accept a late zero exit");
      }
      return;
    }
    if(transition==="timeout-handoff") {
      const testedSpec={...spec,supervision:{...spec.supervision,max_review_seconds:1,max_worker_seconds:1,review_soft_seconds:1}};
      await assert.rejects(ext.startFeature(config,repo,testedSpec,ui,undefined,{graph}),/hard execution budget/);
      const idOf=()=>readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const load=()=>ext.workflowRecord(config,repo,idOf());
      const snapshot=()=>JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:idOf()})));
      const coderLabel="workflow-build-coder-round-1";
      let record=load();
      assert.equal(record.workers[coderLabel]?.attempt?.result?.outcome,"timed_out");
      assert.equal((await ext.workflowStatus(config,repo,idOf())).salvaged_work.length,1,"the first timed-out checkout is preserved before any replacement");
      const issued=JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","driver","--actor-name","handoff-driver","--idempotency-key","handoff-driver"));
      config.driver_credential_file=issued.credential_file;
      await ext.attachDriver(config,record,"Human authorized recovering timed-out coder and reviewer work");
      const authorize=async(labels:string[],extra:Record<string,unknown>={})=>ext.extendPolicy(config,load(),{human_source:"Human authorized one bounded retry of the named timed-out attempts",reason:"Retry timed-out work without extending its original cutoff",retry_timed_out:labels,...extra});
      const coderTaskId=(Object.values(record.graph.lanes)[0] as {task_id:string}).task_id;
      await authorize([coderLabel],{task_id:coderTaskId,repair:{authorize:true}});
      await authorize([],{attempts_per_label:4});
      await assert.rejects(ext.resumeRecord(config,record,ui,undefined,true,"Retry the timed-out coder from its preserved checkout","Human authorized retry after preservation"),/hard execution budget|checkpoint|exhausted|stopped/i);
      record=load();
      assert.equal(record.workers[coderLabel]?.attempt?.result?.outcome,"timed_out");
      assert.equal((await ext.workflowStatus(config,repo,idOf())).salvaged_work.length,2,"the second checkout is preserved before the third attempt");
      await authorize([coderLabel],{task_id:coderTaskId,repair:{authorize:true}});
      await assert.rejects(ext.resumeRecord(config,record,ui,undefined,true,"Retry the second timed-out coder from its preserved checkout","Human authorized retry after preservation"),/hard execution budget|checkpoint|exhausted|stopped/i);
      record=load();
      const timedOutReviews=[...new Set(snapshot().attempts.filter((attempt:{label:string;outcome:string})=>attempt.outcome==="timed_out"&&attempt.label.includes("reviewer")).map((attempt:{label:string})=>attempt.label))];
      assert.equal(timedOutReviews.length,2,"both reviewers timed out without a verdict");
      process.env.FIXTURE_TIMEOUT="0";
      await authorize(timedOutReviews as string[],{review_seconds:30,attempts_per_label:4});
      await ext.resumeRecord(config,record,ui,undefined,true,"Retry the incomplete reviewers with the explicit partial and no-partial evidence","Human authorized bounded reviewer retry");
      record=load();
      assert.equal(record.phase,"done");
      const listed=await ext.workflowStatus(config,repo,idOf());
      assert.equal(listed.salvaged_work.length,2);
      assert.ok(listed.salvaged_work.every((item:{status:string})=>item.status==="preserved"));
      assert.ok(listed.salvaged_work.some((item:{files:Array<{path:string}>})=>item.files.some(file=>file.path==="original.txt")),"the first attempt's uncommitted file survives");
      assert.ok(listed.salvaged_work.some((item:{files:Array<{path:string}>})=>item.files.some(file=>file.path==="replacement.txt")),"the second attempt's uncommitted file survives");
      assert.equal(listed.incomplete_reviews.length,2);
      assert.ok(listed.incomplete_reviews.some((item:{status:string;observations:string[]})=>item.status==="incomplete"&&item.observations.includes("Read the submitted diff")),"the explicit partial is retained as incomplete");
      assert.ok(listed.incomplete_reviews.some((item:{status:string})=>item.status==="none_provided"),"a reviewer without a partial states that none was provided");
      const lane=Object.values(record.graph.lanes)[0] as {task_id:string};
      const reviews=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.reviews.list","--params",JSON.stringify({task_id:lane.task_id,page:{limit:100,after:null}}))).items;
      assert.equal(reviews.length,2,"only the successful retries submit votes");
      assert.ok(reviews.every((review:{passed:boolean})=>review.passed));
      const delivered=git(record.repository,"ls-tree","-r","--name-only",record.last_head);
      assert.match(delivered,/^original\.txt$/m,"the recovered first-attempt file is submitted only by the third coder");
      assert.match(delivered,/^feature\.txt$/m);
      assert.doesNotMatch(delivered,/^replacement\.txt$/m,"discarded replacement WIP is never submitted");
      const launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line));
      assert.equal(launches.filter((launch:{role:string})=>launch.role==="coder").length,3,"two timeouts and one recovery launch, no duplicate");
      assert.equal(launches.filter((launch:{role:string})=>launch.role==="reviewer").length,4,"two timed-out reviewers and two successful retries");
      const beforeReplay=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8");
      await ext.resumeRecord(config,record,ui);
      await ext.resumeRecord(config,load(),ui);
      assert.equal(readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8"),beforeReplay,"repeat resume after completion launches and restores nothing");
      const preserved=listed.salvaged_work.filter((item:{status:string})=>item.status==="preserved");
      report({ workflow_state: record.phase, coder_launches: launches.filter((launch:{role:string})=>launch.role==="coder").length,
        full_reviewer_launches: launches.filter((launch:{role:string})=>launch.role==="reviewer").length,
        admitted_verdicts: reviews.length, coder_timeouts: snapshot().attempts.filter((attempt:{label:string;outcome:string})=>attempt.label===coderLabel&&attempt.outcome==="timed_out").length,
        salvaged_attempts: preserved.length,
        preserved_files: preserved.flatMap((item:{files:Array<{path:string}>})=>item.files.map(file=>file.path)),
        partial_reviews: listed.incomplete_reviews.filter((item:{status:string})=>item.status==="incomplete").length,
        none_provided_reviews: listed.incomplete_reviews.filter((item:{status:string})=>item.status==="none_provided").length,
        delivered_sha: record.last_head, delivered_contains_original: /^original\.txt$/m.test(delivered),
        replacement_submitted: /^replacement\.txt$/m.test(delivered), replay_inert: true });
      console.log("PASS two-timeout handoff: preserved coder WIP survives a destructive replacement, partial reviewers stay incomplete, and replay is inert");
      return;
    }
    if (transition === "phase" || transition === "adopt" || transition==="adopt-decline" || transition==="adopt-verification") {
      const originalGraph = transition === "adopt-verification" ? {format:1,nodes:[graph.nodes[0]]} : transition === "phase" ? {format:1,nodes:[graph.nodes[0]]} : {...graph,output:undefined};
      const initialSpec = transition === "phase" ? {...spec,constraints:"Read-only planning; do not edit or commit",supervision:{...spec.supervision,phase:"planning"}} : {...spec,supervision:undefined};
      let initial = await ext.startFeature(config,repo,initialSpec,ui,undefined,{graph:originalGraph});
      const beforeRun = JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.runs.list","--params",JSON.stringify({project_id:initial.project_id,page:{limit:500,after:null}}))).items.find(r=>r.id===initial.run_id);
      const issued = JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","driver","--actor-name","transition-human","--idempotency-key","transition-human"));
      config.driver_credential_file=issued.credential_file;await ext.attachDriver(config,initial,"Fixture human requests exact transition");
      const specification={goal:spec.goal,phase:"implementation",requirements:[{id:"acceptance",acceptance:spec.acceptance_criteria}],constraints:spec.constraints,verification:spec.validation_command,scope:"Implement this exact approved graph without broadening behavior",references:[`git:${initial.repository_id}:${initial.base}`]};
      const batch = transition === "phase" ? {format:1,nodes:graph.nodes.slice(1),output:"build"} : undefined;
      if (transition === "adopt-verification") {
        // The legacy approved command fails on this preserved candidate (feature.txt does not exist).
        assert.throws(()=>execFileSync("node",["verify-feature.cjs"],{cwd:initial.integration_dir}));
        await assert.rejects(ext.specificationChange(config,initial,{mode:"preview",specification:{...specification,verification:"true"},classification:"implementation_authorization"},true),/legacy verification command/);
        const state=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:initial.run_id})));
        assert.equal(state.revisions.length,0);assert.equal(state.previews.length,0);
        assert.equal(state.legacy_specification.validation_command,"node verify-feature.cjs");
        assert.equal(initial.spec.supervision,undefined);assert.equal(git(initial.integration_dir,"rev-parse","HEAD"),initial.base);
        const after=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.runs.list","--params",JSON.stringify({project_id:initial.project_id,page:{limit:500,after:null}}))).items.find(r=>r.id===initial.run_id);
        assert.deepEqual({...after,driver:undefined},{...beforeRun,driver:undefined},"rejected adoption has no migration effects");
        return;
      }
      const pending=await ext.specificationChange(config,initial,{mode:"preview",specification,classification:"implementation_authorization",batch},transition!=="phase");
      if(transition==="adopt-decline") {
        await ext.resolveSpecificationPreview(config,initial,{preview_id:pending.preview.id,preview_hash:pending.preview.hash,approve:false,human_source:"Fixture human explicitly declines adoption"});
        initial=await ext.continueWorkflow(config,initial,ui,{batch:{format:1,nodes:[],output:"build"}});
        assert.equal(initial.phase,"done");assert.equal(initial.spec.supervision,undefined,"a declined preview must not activate reasoning gates for legacy work");
        return;
      }
      await assert.rejects(ext.resolveSpecificationPreview(config,initial,{preview_id:pending.preview.id,preview_hash:"changed",approve:true,human_source:"Invalid changed preview"}),/preview/);
      await ext.resolveSpecificationPreview(config,initial,{preview_id:pending.preview.id,preview_hash:pending.preview.hash,approve:true,human_source:"Fixture human approved the entire scope, checks, reconciliation and pinned budgets"});
      await ext.specificationChange(config,initial,{mode:"apply",preview_id:pending.preview.id,preview_hash:pending.preview.hash},transition==="adopt");
      initial=await ext.resumeRecord(config,initial,ui);
      if(transition==="adopt") initial=await ext.continueWorkflow(config,initial,ui,{batch:{format:1,nodes:[],output:"build"}});
      assert.equal(initial.phase,"done");
      const afterRun=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.runs.list","--params",JSON.stringify({project_id:initial.project_id,page:{limit:500,after:null}}))).items.find(r=>r.id===initial.run_id);
      assert.equal(afterRun.started_at,beforeRun.started_at);assert.deepEqual(afterRun.limits,beforeRun.limits);assert.equal(initial.run_id,beforeRun.id);
      const state=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:initial.run_id})));
      assert.equal(state.previews[0].applied_revision,transition==="phase"?2:1);assert.equal(state.revisions.at(-1).authorization,pending.preview.id);
      return;
    }
    if(["alternative","alternative-groups"].includes(transition!)) {
      await assert.rejects(ext.startFeature(config,repo,spec,ui,undefined,{graph}),e=>e instanceof ext.AwaitingInput);
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      let record=ext.workflowRecord(config,repo,id);
      const state=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:id})));
      const action=state.actions.find(a=>a.decision.decision.action==="correct" && a.decision.finding_groups.length);
      const lane=Object.values(record.graph.lanes)[0];
      const reviews=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.reviews.list","--params",JSON.stringify({task_id:lane.task_id,page:{limit:500,after:null}}))).items;
      const issued=JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","driver","--actor-name","reproduction-human","--idempotency-key","reproduction-human"));config.driver_credential_file=issued.credential_file;await ext.attachDriver(config,record,"Fixture human supplies a reproduction alternative");
      const alternative={action_id:action.id,finding_ids:action.decision.finding_groups.flatMap(g=>g.finding_ids).sort(),candidate:{repository_id:record.repository_id,commit_id:lane.last_head},reproduction:"Fixture manual observation of the exact acceptance phrase before/after",infeasible_reason:"Fixture simulates an observation unavailable to this automated environment; not a policy waiver",before_observation:"Exact rejected SHA lacks the acceptance phrase",after_observation:"Exact later SHA contains the phrase; independent reviewer observations attached",evidence_refs:reviews.map(r=>r.id)};
      const pending=await ext.specificationChange(config,record,{mode:"preview",alternative});
      await assert.rejects(ext.resolveSpecificationPreview(config,record,{preview_id:pending.preview.id,preview_hash:"changed",approve:true,human_source:"Wrong identity"}),/stale/);
      await ext.resolveSpecificationPreview(config,record,{preview_id:pending.preview.id,preview_hash:pending.preview.hash,approve:false,human_source:"Fixture human declines first alternative"});
      await assert.rejects(ext.specificationChange(config,record,{mode:"apply",preview_id:pending.preview.id,preview_hash:pending.preview.hash}),/fail-before|alternative/);
      const current=await ext.specificationChange(config,record,{mode:"preview",alternative});
      await ext.resolveSpecificationPreview(config,record,{preview_id:current.preview.id,preview_hash:current.preview.hash,approve:true,human_source:"Fixture human explicitly approves these exact attributed observations as the infeasible-automation alternative only"});
      if (transition !== "alternative-groups") await ext.specificationChange(config,record,{mode:"apply",preview_id:current.preview.id,preview_hash:current.preview.hash});
      record=await ext.resumeRecord(config,record,ui);
      assert.equal(record.phase,"done");assert.equal(record.spec.validation_command,"node verify-feature.cjs");assert.equal(record.validation_passed,true);
      if (transition === "alternative-groups") {
        const finalState = JSON.parse(cli("--credential-file", credential_file, "call", "tesselate.v1.supervision.snapshot", "--params", JSON.stringify({run_id:id})));
        assert.equal(action.decision.finding_groups.length, 2);
        assert.equal(finalState.resolutions.length, 1, "one approved alternative resolves all covered groups atomically");
        assert.deepEqual(finalState.resolutions[0].finding_ids, alternative.finding_ids);
      }
      return;
    }
    let capacityWaitObserved = false;
    if (capacity === 1 && !transition) ext.setFaultInjectorForTests((point: string) => {
      if (point !== "capacity-wait") return;
      const id = readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const waiting = ext.workflowRecord(config,repo,id).capacity_waits;
      assert.ok(Object.values(waiting).some((entry: {reason: string})=>entry.reason === "execution-capacity"));
      capacityWaitObserved = true;
    });
    if (missingAck) {
      await assert.rejects(ext.startFeature(config, repo, spec, ui, undefined, { graph }), /not acknowledged/);
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const stopped=ext.workflowRecord(config,repo,id);
      const first=Object.values(stopped.workers).find((w:any)=>w.role==="coder") as any;
      assert.equal(first.attempt.result.outcome,"invalid_output");
      process.env.FIXTURE_MISSING_ACK="0";
      const resumed=await ext.resumeRecord(config,stopped,ui);
      assert.equal(resumed.phase,"done","missing model acknowledgment has a bounded retry path");
      const ledger=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:id})));
      assert.equal(ledger.attempts.filter(a=>a.label===Object.keys(stopped.workers).find(label=>stopped.workers[label].role==="coder")).length,2);
      return;
    }
    if (transition === "retrieval-repeat") {
      await assert.rejects(ext.startFeature(config, repo, spec, ui, undefined, { graph }), /repeated retrieval made no progress/);
      const id = readdirSync(join(state_dir, "omp-runs")).find(ext.isRunId)!;
      const stopped = ext.workflowRecord(config, repo, id);
      assert.ok(!Object.values(stopped.workers).some(w => w.role === "coder"), "no-progress retrieval must not dispatch code");
      const status = await ext.workflowStatus(config, repo, id);
      assert.notEqual(status.state, "finished");
      return;
    }
    if (transition === "checkpoint-recovery") {
      const recoverySpec={...spec,supervision:{...spec.supervision!,max_checkpoint_seconds:8}};
      const idOf=()=>readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const command=(credential:string,value:Record<string,unknown>)=>{
        const version=JSON.parse(cli("--credential-file",credential,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:idOf()}))).version;
        const response=JSON.parse(cli("--credential-file",credential,"call","tesselate.v1.supervision.command","--params",JSON.stringify({run_id:idOf(),expected_version:version,command:value}),"--idempotency-key",randomUUID()));
        return response.value ?? response;
      };
      const snapshot=()=>JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:idOf()})));
      // Stop at a deliberate driver-owned pause: no workflow-failure checkpoint is created.
      ext.setFaultInjectorForTests((point:string)=>{if(point==="after-finding-disposition") throw new ext.AwaitingInput("fixture paused before historical dispatch");});
      await assert.rejects(ext.startFeature(config,repo,recoverySpec,ui,undefined,{graph}),error=>error instanceof ext.AwaitingInput);
      ext.setFaultInjectorForTests(()=>{});
      let record=ext.workflowRecord(config,repo,idOf());
      const lane=Object.values(record.graph!.lanes)[0];
      // Production had already saved the round-2 revision projection before dispatching.
      const pausedFindings=lane.current_finding_ids ?? [];
      lane.previous_finding_ids.push(...pausedFindings);
      lane.round++;lane.phase="revision";lane.commit_refs=undefined;lane.round_id=undefined;
      writeFileSync(join(state_dir,"omp-runs",record.run_id,"record.json"),JSON.stringify(record),{mode:0o600});
      const before=snapshot();
      const applied=before.checkpoints.find((c:any)=>c.reason==="reviews-complete" && c.status==="applied");
      const action=before.actions.find((a:any)=>a.checkpoint_id===applied.id);
      assert.ok(action && action.decision.finding_groups.length>=1,"the fixture correction has scoped original findings");
      const findings=action.decision.finding_groups.flatMap((g:any)=>g.finding_ids).sort();
      assert.deepEqual([...new Set(findings)],findings);
      // This is the exact shape the previous controller opened: unresolved original findings,
      // no reviewer list, so the native scope validator rejected its correct assessment.
      const dispatchKey=`${before.revisions.at(-1).revision}:dispatch:${lane.task_id}:2`;
      assert.ok(!before.checkpoints.some((c:any)=>c.key===dispatchKey),"round two never received a durable dispatch");
      const opened=command(credential_file,{kind:"open",key:dispatchKey,
        reason:"before-implementation",task_id:lane.task_id,candidate:{repository_id:record.repository_id,commit_id:lane.last_head},
        packet:{reason:"before-implementation",round:2,reviews:[],evidence_refs:["advisory:fixture"],
          unresolved_groups:action.decision.finding_groups.map((g:any)=>({action_id:action.id,...g}))},retrieval_limits:null});
      const failed=opened.checkpoints.find((c:any)=>c.key===dispatchKey);
      command(credential_file,{kind:"start",checkpoint_id:failed.id});
      let rejection="";
      try { command(credential_file,{kind:"propose",proposal:{...action.decision,checkpoint_id:failed.id,spec_revision:failed.spec_revision,
        evidence_version:failed.evidence_version,candidate:failed.candidate}}); } catch(error) { rejection=String((error as Error).message); }
      assert.match(rejection,/finding outside checkpoint scope or grouped twice/);
      command(credential_file,{kind:"fail",checkpoint_id:failed.id,error:(rejection.match(/finding outside checkpoint scope or grouped twice/)![0])});
      const captured=snapshot().checkpoints.find((c:any)=>c.id===failed.id);
      assert.equal(captured.status,"failed");assert.equal(captured.attempts,1);
      // Production's assessment window had long expired before dispatch; wait out the same pinned clock.
      await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(captured.started_at)+8_000-Date.now()+250)));
      assert.ok(Date.parse(captured.started_at)+8_000<Date.now(),"the historical assessment window is genuinely expired");
      assert.deepEqual(captured.packet,opened.checkpoints.find((c:any)=>c.id===failed.id).packet);
      assert.ok(captured.started_at,"the historical assessment clock is retained");
      // Install the stock bridge so the exact human-facing recover command is exercised.
      process.env.FREEHAND_HOME=join(root,"freehand-home");
      installLauncher(bin, "stock");
      cli("--credential-file",credential_file,"install","freehand");
      const bridge=JSON.parse(readFileSync(join(state_dir,"freehand-bridge","config.json"),"utf8"));
      config.driver_credential_file=bridge.driver_credential_file;
      await ext.attachDriver(config,record,"Fixture human reviews the historical failed dispatch");
      const recover=(body:Record<string,unknown>)=>{
        const request=join(root,`recover-${randomUUID()}.json`);writeFileSync(request,JSON.stringify({repo,run_id:record.run_id,...body}),{mode:0o600});
        return JSON.parse(cli("feature","recover","--request",request));
      };
      const agent=JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","cli","--actor-name","recovery-observer","--idempotency-key","recovery-observer"));
      assert.throws(()=>command(agent.credential_file,{kind:"preview_recovery",id:randomUUID(),checkpoint_id:failed.id,assessment_seconds:2}),/not authorized|forbidden/i);
      try { recover({mode:"preview",checkpoint_id:failed.id,assessment_seconds:9}); assert.fail("oversized recovery window was accepted"); }
      catch(error) { const e=error as {stdout?:Buffer}; assert.match(String(e.stdout??""),/exceed the pinned checkpoint ceiling/); }
      const preview=recover({mode:"preview",checkpoint_id:failed.id,assessment_seconds:7});
      assert.equal(preview.status,"needs-approval");
      assert.equal(preview.preview.corrections.length,1);
      assert.deepEqual(preview.preview.corrections[0].decision.finding_groups.flatMap((g:any)=>g.finding_ids).sort(),findings);
      assert.equal(preview.preview.attempts_spent,1);assert.equal(preview.preview.attempts_remaining,1);
      assert.ok(Date.parse(preview.preview.original_assessment_deadline)<Date.now());
      const applyRequest=join(root,"recover-apply.json");
      writeFileSync(applyRequest,JSON.stringify({repo,run_id:record.run_id,mode:"apply",preview_id:preview.preview.id,preview_hash:preview.preview.hash}),{mode:0o600});
      assert.throws(()=>cli("feature","recover","--request",applyRequest),/Command failed/);
      const resolveRequest=join(root,"recover-resolve.json");
      writeFileSync(resolveRequest,JSON.stringify({repo,run_id:record.run_id,preview_id:preview.preview.id,preview_hash:preview.preview.hash,
        approve:true,human_source:"Human approved the exact displayed bounded recovery window"}),{mode:0o600});
      cli("feature","resolve","--request",resolveRequest);
      const recoveryApplied=JSON.parse(cli("feature","recover","--request",applyRequest));
      assert.equal(recoveryApplied.status,"applied");assert.equal(recoveryApplied.replacement_id,preview.preview.replacement_id);
      const appliedState=snapshot();
      const old=appliedState.checkpoints.find((c:any)=>c.id===failed.id);
      assert.equal(old.status,"superseded");assert.equal(old.attempts,1);assert.equal(old.error,captured.error);
      assert.equal(old.started_at,captured.started_at);assert.deepEqual(old.packet,captured.packet);
      assert.equal(appliedState.actions.length,before.actions.length,"no new correction or finding authority");
      assert.deepEqual(appliedState.revisions,before.revisions);assert.deepEqual(appliedState.resolutions,before.resolutions);
      const priorDispatches=before.checkpoints.filter((c:any)=>c.reason==="before-implementation").length;
      assert.equal(appliedState.checkpoints.filter((c:any)=>c.reason==="before-implementation").length,priorDispatches + 2,
        "the captured failure remains plus exactly one replacement, with no duplicate dispatch");
      assert.equal(appliedState.checkpoints.filter((c:any)=>c.status!=="superseded").length,before.checkpoints.filter((c:any)=>c.status!=="superseded").length + 1,"the superseded historical checkpoint is not an active gate");
      assert.equal(JSON.parse(cli("feature","recover","--request",applyRequest)).status,"applied","replay is inert");
      const launches=()=>readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line));
      const beforeLaunchCount=launches().length;
      record=await ext.resumeRecord(config,record,ui,undefined,true,"Fixture human recovers the exact approved dispatch after its historical window expired");
      const after=snapshot();
      const replacement=after.checkpoints.find((c:any)=>c.supersedes===failed.id);
      assert.equal(replacement.status,"applied");assert.equal(replacement.attempts,2);
      assert.equal(replacement.packet.dispatch_only,true);assert.deepEqual(replacement.packet.unresolved_groups,[]);
      assert.deepEqual(replacement.proposal.decision,{action:"continue"});
      assert.deepEqual([...new Set(replacement.packet.applied_corrections.map((c:any)=>c.action_id))],[action.id]);
      assert.ok(findings.every((id:string)=>replacement.packet.applied_corrections[0].finding_ids.includes(id)),"every open finding is retained by ID");
      assert.equal(replacement.packet.applied_corrections[0].correction,undefined,"authoritative prose is referenced, not duplicated");
      const coders=launches().filter(w=>w.role==="coder");
      assert.equal(coders.length,2,"only the remaining coder attempt runs");
      const brief=JSON.parse(coders[1].correction);
      assert.deepEqual([...new Set(brief.corrections.map((c:any)=>c.action_id))],[action.id]);
      assert.deepEqual(brief.corrections.flatMap((c:any)=>c.finding_groups.flatMap((g:any)=>g.finding_ids)).sort(),findings);
      assert.equal(record.phase,"done");
      assertSharedRegression(record,after);
      assert.equal(record.limits.max_task_retries,2);assert.equal(record.limits.max_review_rounds,3);
      const reviews=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.reviews.list","--params",
        JSON.stringify({task_id:lane.task_id,page:{limit:500,after:null}}))).items;
      assert.equal(reviews.filter((r:any)=>r.passed && findings.every((id:string)=>r.resolved_findings.some((f:any)=>f.finding_id===id))).length,2);
      assert.equal(record.validation_passed,true);
      const finalLaunches=launches().length;
      await ext.resumeRecord(config,record,ui,undefined,true,"Idempotent replay after completed recovery");
      assert.equal(launches().length,finalLaunches,"recovery is not repeated after completion");
      console.log("PASS checkpoint recovery: exact preview, human approval, preserved history/budgets, remaining attempt only");
      return;
    }
    let record;
    if (detached) {
      installLauncher(bin, "detached");
      cli("--credential-file", credential_file, "install", "freehand");
      const request = join(root, "start.json");
      writeFileSync(request, JSON.stringify({ repo, ...spec, graph }), { mode: 0o600 });
      const before = Date.now();
      const receipt = JSON.parse(cli("feature", "start", "--request", request));
      assert.equal(receipt.status, "launched"); assert.ok(receipt.pid); assert.ok(Date.now() - before < 2000, "detached start returns promptly");
      assert.equal(statSync(receipt.log).mode & 0o077, 0);
      assert.throws(() => cli("feature", "start", "--request", request), /Another Freehand driver command/);
      // Large-artifact fixtures exercise several fresh calls at each checkpoint.
      // This is the test's whole-run wait, not a production evidence deadline.
      const deadline = Date.now() + (transition === "retrieval-notes" ? 90_000 : 30_000);
      while (Date.now() < deadline) {
        const ids = existsSync(join(state_dir, "omp-runs")) ? readdirSync(join(state_dir, "omp-runs")).filter(ext.isRunId) : [];
        if (ids.length) {
          const path = join(state_dir, "omp-runs", ids[0], "record.json");
          if (existsSync(path)) { record = JSON.parse(readFileSync(path, "utf8")); if (record.phase === "done" || record.error || (transition === "launcher-recovery" && record.graph?.waiting?.kind === "batch")) break; }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (transition === "launcher-recovery") {
        const waitForExit = async (pid: number) => {
          const until = Date.now() + 5000;
          while (Date.now() < until) {
            try { process.kill(pid,0); } catch (error) { if (error.code === "ESRCH") return; throw error; }
            await new Promise(resolve=>setTimeout(resolve,50));
          }
          throw new Error(`Fixture controller ${pid} did not release its process/lock`);
        };
        await waitForExit(receipt.pid);
        assert.equal(record?.graph?.waiting?.kind, "batch", readFileSync(receipt.log,"utf8"));
        const recordPath = join(state_dir,"omp-runs",record.run_id,"record.json");
        unlinkSync(recordPath);
        const continueRequest = join(root,"continue.json");
        writeFileSync(continueRequest,JSON.stringify({repo,run_id:record.run_id,batch:{format:1,nodes:[],output:"build"}}),{mode:0o600});
        const continued = JSON.parse(cli("feature","continue","--request",continueRequest));
        assert.equal(continued.status,"launched","missing projection cannot select a foreground controller");
        const until=Date.now()+30_000;
        while(Date.now()<until) {
          if(existsSync(recordPath)) {record=JSON.parse(readFileSync(recordPath,"utf8"));if(record.phase==="done" || record.error)break;}
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        assert.equal(record.phase,"done",readFileSync(continued.log,"utf8"));
        await waitForExit(continued.pid);
        const stale={...record,spec:{...record.spec,supervision:undefined}};
        writeFileSync(recordPath,JSON.stringify(stale),{mode:0o600});
        const resumeRequest=join(root,"resume.json");
        writeFileSync(resumeRequest,JSON.stringify({repo,run_id:record.run_id}),{mode:0o600});
        const resumed=JSON.parse(cli("feature","resume","--request",resumeRequest));
        assert.equal(resumed.status,"launched","stale projection cannot suppress authoritative detached resume");
        const deadline=Date.now()+10_000;
        while(Date.now()<deadline && !readFileSync(resumed.log,"utf8").includes('"finished"')) await new Promise(resolve=>setTimeout(resolve,100));
        assert.ok(readFileSync(resumed.log,"utf8").includes('"finished"'),readFileSync(resumed.log,"utf8"));
        await waitForExit(resumed.pid);
        record=ext.workflowRecord(config,repo,record.run_id);
      }
      assert.equal(record?.phase, "done", readFileSync(receipt.log, "utf8"));
      const statusRequest = join(root, "status.json");
      writeFileSync(statusRequest, JSON.stringify({ repo, run_id: record.run_id }));
      const status = JSON.parse(cli("feature", "status", "--request", statusRequest));
      assert.equal(status.state, "finished");
      assert.equal(status.supervision.live_delivery, "unavailable");
    } else if (escalate || transition === "fixture-ambiguity") {
      await assert.rejects(ext.startFeature(config, repo, spec, ui, undefined, { graph }), error => error instanceof ext.AwaitingInput);
      const id = readdirSync(join(state_dir, "omp-runs")).find(ext.isRunId)!;
      record = ext.workflowRecord(config, repo, id);
      const issued = JSON.parse(cli("--credential-file", credential_file, "credential", "issue", "--role", "driver", "--actor-name", "fixture-liaison", "--idempotency-key", "liaison"));
      config.driver_credential_file = issued.credential_file;
      await ext.attachDriver(config, record, "Relay fixture human's answer");
      const driverSnapshot=JSON.parse(cli("--credential-file",issued.credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:id})));
      assert.equal(driverSnapshot.controller_record,undefined,"Driver snapshots do not expose private worker credential references");
      assert.throws(()=>cli("--credential-file",issued.credential_file,"call","tesselate.v1.supervision.command","--params",JSON.stringify({run_id:id,expected_version:driverSnapshot.version,command:{kind:"record_projection",record}}),"--idempotency-key","driver-forbidden-projection"),/forbidden/);
      const status = await ext.workflowStatus(config, repo, id);
      assert.equal(status.state, "needs-approval"); assert.equal(status.error, undefined);
      const pending = status.waiting;
      const response = { checkpoint_id: pending.checkpoint_id, spec_revision: pending.spec_revision, evidence_version: pending.evidence_version, choice: "preserve", human_source: "Fixture human explicitly chose preserve" };
      await assert.rejects(ext.resolveSupervisor(config, record, { ...response, spec_revision: response.spec_revision + 1 }), /stale/);
      await ext.resolveSupervisor(config, record, response);
      record = await ext.resumeRecord(config, record, ui);
    } else if (["cross-round","two-corrections"].includes(transition!)) {
      const options=join(root,"round-options.json"),script=join(root,"controller.cjs");
      copyFileSync(join(here,"tests/fixtures/controller.cjs"),script);
      copyFileSync(join(here,"tests/fixtures/faults.cjs"),join(root,"faults.cjs"));
      writeFileSync(options,JSON.stringify({config,repo,spec,graph,scenario:transition,
        extension:pathToFileURL(join(root,"tesselate.ts")).href}),{mode:0o600});
      assert.throws(()=>execFileSync("bun",[script,options,"start"],{env:process.env}),e=>e.status===93);
      faults.verifyFaultTrigger(state_dir, transition!);
      execFileSync("bun",[script,options,"resume"],{env:process.env});
      const id=readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;record=ext.workflowRecord(config,repo,id);
      const lane=Object.values(record.graph.lanes)[0];
      const nativeCall=<T>(op: string, params: unknown): T => JSON.parse(cli("--credential-file",credential_file,"call",
        `tesselate.v1.${op}`,"--params",JSON.stringify(params)));
      const beforeResume=evidence.readReviewEvidence(state_dir,nativeCall,id,lane.task_id);
      execFileSync("bun",[script,options,"resume"],{env:process.env});
      const replay=evidence.replayProblems(beforeResume,
        evidence.readReviewEvidence(state_dir,nativeCall,id,lane.task_id));
      assert.deepEqual(replay,[],`second resume must be inert: ${replay.join("; ")}`);
    } else if (moversOverflow) {
      process.env.FIXTURE_MOVERS_RETRIEVAL = "1";
      // The failing boundary is the native `open` command. Wrap the real CLI so
      // the exact packet crossing that boundary is captured before the coordinator
      // can reject it; the wrapper never changes the binary's behavior.
      const packetLog = join(state_dir, "movers-checkpoint-packets.jsonl");
      const capture = join(bin, "capturing-tesselate");
      writeFileSync(capture, `#!/usr/bin/env node
const cp=require('node:child_process'),fs=require('node:fs');
const args=process.argv.slice(2),at=args.indexOf('call');
if(at>=0 && args[at+1]==='tesselate.v1.supervision.command') {
  const index=args.indexOf('--params');
  if(index>=0) try {
    const params=JSON.parse(args[index+1]),command=params?.command;
    if(command && (command.kind==='open'||command.kind==='refresh_checkpoint')) {
      fs.appendFileSync(process.env.FIXTURE_PACKET_LOG,JSON.stringify({kind:command.kind,key:command.key,reason:command.reason,packet:command.packet})+'\\n');
    }
  } catch(error) {}
}
const result=cp.spawnSync(${JSON.stringify(binary)},args,{stdio:'inherit'});
if(result.error) throw result.error;
process.exit(result.status ?? 1);
`, { mode: 0o755 });
      config.binary = capture;
      process.env.FIXTURE_PACKET_LOG = packetLog;
      let applies = 0;
      ext.setFaultInjectorForTests(point => {
        if (point !== "after-decision-apply") return;
        applies++;
        // The fourth apply is the second reviews-complete checkpoint. Stop after
        // its correction is durable so a fixed build proves admission without
        // requiring a third coding round in this incident fixture.
        if (applies === 4) throw new ext.AwaitingInput("Movers checkpoint admitted");
      });
      let failure: unknown;
      try { await ext.startFeature(config, repo, spec, ui, undefined, { graph }); }
      catch (error) { failure = error; }
      ext.setFaultInjectorForTests(() => {});
      const id = readdirSync(join(state_dir,"omp-runs")).find(ext.isRunId)!;
      const record = ext.workflowRecord(config, repo, id);
      const lane = record.graph.lanes.build;
      const call = (op: string, params: unknown) => JSON.parse(cli("--credential-file",credential_file,"call",
        `tesselate.v1.${op}`,"--params",JSON.stringify(params)));
      const page = { limit: 100, after: null };
      const snapshot = () => call("supervision.snapshot",{run_id:id});
      const state = snapshot();
      const rounds = call("reviews.rounds.list",{task_id:lane.task_id,page}).items;
      const verdicts = call("reviews.list",{task_id:lane.task_id,page}).items;
      assert.equal(rounds.length, 2, "the incident history has a Foundation correction and one Movers review round");
      const firstRound = rounds[0], finalRound = rounds[1];
      const firstReviews = verdicts.filter(review => review.round_id === firstRound.id);
      const finalReviews = verdicts.filter(review => review.round_id === finalRound.id);
      assert.equal(firstReviews.length, 3);
      assert.equal(finalReviews.length, 3);
      assert.ok(firstReviews.every(review => !review.passed && review.findings.length));
      assert.ok(finalReviews.every(review => !review.passed && review.findings.length));
      assert.equal(new Set(finalReviews.map(review => review.reviewer)).size, 3, "three distinct reviewer identities");
      assert.equal(new Set(finalReviews.map(review => review.round_id)).size, 1,
        "all three rejections were admitted to the same round");
      assert.equal(finalRound.commit_refs.length, 1);
      const finalSha = finalRound.commit_refs.at(-1).commit_id;
      assert.equal(finalReviews.reduce((total, review) => total + review.findings.length, 0), 16);
      const findingLocations = finalReviews.flatMap(review => review.findings.map(finding => finding.location));
      assert.ok(new Set(findingLocations).size < findingLocations.length, "overlapping findings remain distinct entries");
      assert.equal(new Set(verdicts.flatMap(review => review.findings.map(finding => finding.id))).size,
        firstReviews.reduce((total, review) => total + review.findings.length, 0) + 16);
      assert.equal(state.resolutions.length, 18, "the Foundation correction was independently assessed finding by finding");
      assert.equal(new Set(state.resolutions.map(resolution => resolution.action_id)).size, 1);
      const advisory = (state.artifacts ?? []).find(artifact => artifact.kind === "advisory_markdown");
      assert.ok(advisory && Buffer.byteLength(advisory.content) > 8192, "a large advisory is retained as an immutable artifact");
      const packets = readFileSync(packetLog, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
      const packet = packets.find(entry => entry.reason === "reviews-complete" && entry.packet?.round === 2);
      assert.ok(packet, "the rounds-complete checkpoint crossed the native open boundary");
      assert.equal(packet.kind, "open");
      assert.equal(packet.packet.candidate, finalSha, "the assembled checkpoint names the reviewed SHA");
      assert.equal(packet.packet.reviews.length, 3);
      assert.equal(packet.packet.reviews.reduce((total, review) => total + review.findings.length, 0), 16);
      assert.equal(packet.packet.resolutions.reduce((total: number, resolution: { finding_ids: string[] }) =>
        total + resolution.finding_ids.length, 0), 18);
      assert.ok(packet.packet.artifact_manifest.some(item => item.id === advisory.id));
      const expectedOverflow = comparison?.expect === "overflow" || process.env.FIXTURE_MOVERS_EXPECT_OVERFLOW === "1";
      if (expectedOverflow) {
        assert.equal(packet.packet.resolutions.length, 18, "the pre-fix packet still carries every accumulated resolution");
      } else {
        assert.equal(packet.packet.resolution_count, 18);
        assert.equal(packet.packet.resolutions.length, 1, "accumulated resolutions are one grouped disposition ledger");
        assert.ok(packet.packet.reviews.every((review: { full_artifact_id?: string; full_artifact_hash?: string;
          claim_scope?: string }) => review.full_artifact_id && review.full_artifact_hash && review.claim_scope),
          "every reviewed body is referenced by an immutable hashed artifact");
        assert.ok(packet.packet.reviews.every((review: { findings: Array<{ claim?: string; evidence?: string }> }) =>
          review.findings.every(finding => finding.claim && !("evidence" in finding))),
          "the packet carries one-line claims, never shortened finding prose");
      }
      const revision = state.revisions.at(-1)!;
      const sectionBytes = Object.fromEntries(Object.entries(packet.packet)
        .map(([section, value]) => [section, Buffer.byteLength(JSON.stringify(value))]));
      const specBytes = Buffer.byteLength(JSON.stringify(revision));
      const packetBytes = Buffer.byteLength(JSON.stringify(packet.packet));
      const nativeBytes = Buffer.byteLength(JSON.stringify([revision, packet.packet]));
      const failureText = String(failure ?? "");
      const nativeOverflow = /checkpoint packet exceeds 32 KiB/.test(failureText);
      const envelopeOverflow = /Supervisor packet exceeds 32 KiB/.test(failureText);
      assert.ok(!/review .*evidence ceiling|retrieval .*exhaust/i.test(failureText),
        `the incident must not fail in review admission or retrieval: ${failureText}`);
      const control = state.checkpoints.find(checkpoint => checkpoint.reason === "reviews-complete" &&
        checkpoint.candidate?.commit_id === firstRound.commit_refs.at(-1).commit_id);
      assert.ok(control, "the smaller first checkpoint is the fixture's successful control");
      assert.equal(control.status, "applied");
      assert.ok(Buffer.byteLength(JSON.stringify([revision, control.packet])) < 32768);
      const admitted = state.checkpoints.find(checkpoint => checkpoint.reason === "reviews-complete" &&
        checkpoint.candidate?.commit_id === finalSha && checkpoint.status === "applied");
      if (expectedOverflow) {
        assert.equal(nativeOverflow, true, `expected the native open boundary to reject the assembled packet: ${failureText}`);
        assert.equal(envelopeOverflow, false);
        assert.ok(nativeBytes > 32768, `assembled packet ${nativeBytes} must exceed 32768`);
      } else {
        assert.equal(nativeOverflow, false, `the fixed build must admit the packet: ${failureText}`);
        assert.equal(envelopeOverflow, false);
        assert.ok(admitted, "the assessment was applied after the packet was admitted");
        const retrievals = (state.retrievals ?? []).filter((review: { checkpoint_id: string }) =>
          review.checkpoint_id === admitted.id);
        assert.equal(retrievals.length, 1, "the supervisor retrieves decisive detail once within the bounded budget");
        const revealed = retrievals.map(review => review.excerpt ?? "").join("");
        assert.match(revealed, /proposed_correction/,
          "the retrieval returns the finding prose, proposed corrections and resolution reasons the packet referenced");
        assert.match(revealed, /(?:first Build tick|brake|redirected arrival)/,
          "the retrieved artifact contains the decisive reviewed evidence");
        const retrieved = retrievals[0].artifact_id;
        const stored = (state.artifacts ?? []).find(artifact => artifact.id === retrieved);
        const manifest = packet.packet.artifact_manifest.find((item: { id: string }) => item.id === retrieved);
        assert.ok(stored && manifest, "the retrieved artifact is admitted and named in the packet manifest");
        assert.equal(manifest.hash, stored.hash, "the manifest hash verifies the retrieved artifact");
        assert.equal(createHash("sha256").update(JSON.stringify(stored.content)).digest("hex"), stored.hash,
          "the retrieved body still matches its admitted hash");
        const grouped = admitted.proposal.finding_groups.flatMap((group: { finding_ids: string[] }) => group.finding_ids);
        assert.equal(new Set(grouped).size, 16, "the supervisor groups all sixteen entries without losing an ID");
        for (const review of finalReviews) {
          const claimed = packet.packet.reviews.find((item: { id: string }) => item.id === review.id);
          assert.equal(claimed.reviewer, review.reviewer, "the packet keeps each rejection's reviewer identity");
          for (const found of review.findings) {
            const entry = claimed.findings.find((item: { id: string }) => item.id === found.id);
            assert.ok(entry, `finding ${found.id} remains assessable`);
            assert.equal(entry.severity, found.severity, "severity survives compaction");
            assert.equal(entry.location, found.location, "location survives compaction");
          }
        }
      }
      let resumedEvidence: Record<string, unknown> | null = null;
      if (!expectedOverflow) {
        const finalCandidate = record.graph.lanes.build.last_head;
        const launchesBefore = evidence.readLaunches(state_dir);
        const beforeResume = {
          correction_actions: (state.actions ?? []).filter(action => action.decision.decision.action === "correct").length,
          checkpoints: state.checkpoints.length,
          rounds: rounds.length,
          verdicts: verdicts.length,
          review_corrections: (state.review_corrections ?? []).length,
          coder_launches: evidence.coderLaunches(launchesBefore).length,
          reviewer_launches: evidence.reviewerLaunches(launchesBefore).length,
        };
        ext.setFaultInjectorForTests(point => {
          if (point === "after-correction-brief-pin") throw new ext.AwaitingInput("Movers durable brief captured before dispatch");
        });
        let firstResumeFailure: unknown;
        try { await ext.resumeRecord(config, ext.workflowRecord(config, repo, id), ui); }
        catch (error) { firstResumeFailure = error; }
        ext.setFaultInjectorForTests(() => {});
        assert.ok(firstResumeFailure instanceof ext.AwaitingInput,
          `resume must reach the durable brief without a new coding round: ${String(firstResumeFailure)}`);
        const afterFirst = snapshot();
        const resumed = ext.workflowRecord(config, repo, id);
        const launchAfter = evidence.readLaunches(state_dir);
        const pin = resumed.graph.lanes.build.correction_brief_pin;
        assert.ok(pin, "the durable correction brief is pinned on the run record");
        assert.equal(pin.candidate, finalCandidate, "the brief stays bound to the reviewed SHA");
        assert.equal(pin.revision, afterFirst.revisions.at(-1).revision, "the brief stays bound to the immutable specification revision");
        assert.equal(typeof pin.digest, "string");
        assert.equal(pin.digest.length, 64, "the durable brief carries a full digest");
        const dispatch = afterFirst.checkpoints.filter((checkpoint: { reason: string; packet?: { dispatch_only?: boolean };
          status: string }) => checkpoint.reason === "before-implementation" && checkpoint.packet?.dispatch_only === true).at(-1);
        assert.ok(dispatch && dispatch.status === "applied", "the dispatch checkpoint reuses the applied correction");
        assert.equal(dispatch.candidate.commit_id, finalCandidate, "the dispatch checkpoint stays on the reviewed SHA");
        assert.equal(dispatch.task_id, resumed.graph.lanes.build.task_id, "the dispatch checkpoint stays on the same task");
        const correctionActions = (checkpoints: { actions?: Array<{ decision: { decision: { action: string } } }> }) =>
          (checkpoints.actions ?? []).filter(action => action.decision.decision.action === "correct").length;
        assert.equal(correctionActions(afterFirst), beforeResume.correction_actions,
          "no duplicate correction action is created");
        assert.equal(afterFirst.checkpoints.length, beforeResume.checkpoints + 1, "one dispatch checkpoint is added");
        assert.equal((afterFirst.review_corrections ?? []).length, beforeResume.review_corrections,
          "no review-correction allowance is consumed for reconstruction");
        assert.equal(evidence.coderLaunches(launchAfter).length, beforeResume.coder_launches,
          "reconstruction launches no coder");
        assert.equal(evidence.reviewerLaunches(launchAfter).length, beforeResume.reviewer_launches,
          "reconstruction launches no reviewer");
        assert.equal(rounds.length, beforeResume.rounds, "no review round is created for reconstruction");
        assert.equal(verdicts.length, beforeResume.verdicts, "no new vote is recorded for reconstruction");

        ext.setFaultInjectorForTests(point => {
          if (point === "after-attempt-reservation:coder") throw new ext.AwaitingInput("Movers replay stopped before coder launch");
        });
        let replayFailure: unknown;
        try { await ext.resumeRecord(config, ext.workflowRecord(config, repo, id), ui); }
        catch (error) { replayFailure = error; }
        ext.setFaultInjectorForTests(() => {});
        assert.ok(replayFailure instanceof ext.AwaitingInput, "the replayed resume reaches the correction dispatch");
        const replay = snapshot();
        assert.equal(correctionActions(replay), correctionActions(afterFirst), "replay creates no duplicate correction action");
        assert.equal(replay.checkpoints.length, afterFirst.checkpoints.length, "replay opens no duplicate checkpoint");
        assert.equal((replay.review_corrections ?? []).length, (afterFirst.review_corrections ?? []).length,
          "replay consumes no additional review-correction allowance");
        assert.equal(evidence.coderLaunches(evidence.readLaunches(state_dir)).length, beforeResume.coder_launches,
          "replay has not launched a coder yet; the reservation precedes the spawn");
        resumedEvidence = {
          durable_brief_candidate: pin.candidate,
          durable_brief_revision: pin.revision,
          durable_brief_round: pin.round,
          durable_brief_digest: pin.digest,
          resume_correction_actions_delta: correctionActions(afterFirst) - beforeResume.correction_actions,
          resume_checkpoints_delta: afterFirst.checkpoints.length - beforeResume.checkpoints,
          resume_rounds_delta: rounds.length - beforeResume.rounds,
          resume_verdicts_delta: verdicts.length - beforeResume.verdicts,
          resume_coder_launches_delta: evidence.coderLaunches(launchAfter).length - beforeResume.coder_launches,
          resume_reviewer_launches_delta: evidence.reviewerLaunches(launchAfter).length - beforeResume.reviewer_launches,
          resume_allowance_delta: (afterFirst.review_corrections ?? []).length - beforeResume.review_corrections,
          replay_correction_actions_delta: correctionActions(replay) - correctionActions(afterFirst),
          replay_checkpoints_delta: replay.checkpoints.length - afterFirst.checkpoints.length,
          replay_allowance_delta: (replay.review_corrections ?? []).length - (afterFirst.review_corrections ?? []).length,
          replay_coder_launches_delta: evidence.coderLaunches(evidence.readLaunches(state_dir)).length - beforeResume.coder_launches,
        };
      }
      const observation = {
        point: "final" as const,
        fixture: transition,
        workflow_state: record.phase,
        recovery_outcome: expectedOverflow ? "overflow" : "admitted",
        failing_boundary: nativeOverflow ? "native_open" : envelopeOverflow ? "supervisor_envelope" : admitted ? "none" : "other",
        packet_bytes: packetBytes,
        native_bytes: nativeBytes,
        spec_bytes: specBytes,
        packet_sections: sectionBytes,
        packet_limit_bytes: 32768,
        headroom_bytes: Math.max(0, 32768 - nativeBytes),
        bytes_over_limit: Math.max(0, nativeBytes - 32768),
        control_packet_bytes: Buffer.byteLength(JSON.stringify([revision, control.packet])),
        control_admitted: control.status === "applied",
        admitted_checkpoint: Boolean(admitted),
        review_rounds: rounds.length,
        admitted_verdicts: finalReviews.length,
        rejected_verdicts: finalReviews.filter(review => !review.passed).length,
        distinct_reviewers: new Set(finalReviews.map(review => review.reviewer)).size,
        final_findings: finalReviews.reduce((total, review) => total + review.findings.length, 0),
        overlapping_findings: findingLocations.length - new Set(findingLocations).size,
        prior_resolutions: state.resolutions.length,
        advisory_bytes: advisory ? Buffer.byteLength(advisory.content) : 0,
        delivered_sha: finalSha,
        failure: failureText.slice(0, 500),
        coder_launches: evidence.coderLaunches(evidence.readLaunches(state_dir)).length,
        full_reviewer_launches: evidence.reviewerLaunches(evidence.readLaunches(state_dir)).length,
        coding_attempts: call("tasks.list",{run_id:id,page}).items.find((task: { id: string }) => task.id === lane.task_id)?.attempts ?? null,
        correction_calls_reserved: (state.review_corrections ?? []).flatMap((plan: { turns?: unknown[] }) => plan.turns ?? []).length,
        mock_provider_calls: null,
        ...(resumedEvidence ?? {}),
      };
      observeRecovery?.(observation as unknown as RecoveryObservation);
      console.log(JSON.stringify(observation));
      delete process.env.FIXTURE_MOVERS_RETRIEVAL;
      return;
    } else record = await ext.startFeature(config, repo, spec, ui, undefined, { graph });
    assert.equal(record.phase, "done"); assert.equal(record.validation_passed, true);
    const state = JSON.parse(cli("--credential-file", credential_file, "call", "tesselate.v1.supervision.snapshot", "--params", JSON.stringify({ run_id: record.run_id })));
    if (transition === "stock-guidance") {
      const result=await steering;
      assert.equal(result.status,"queued");
      const current=record.workers[steeredLabel!];
      assert.equal(current.attempt.result.outcome,"succeeded","nonessential unsupported steering cannot invalidate current output");
      const prompt=JSON.parse(readFileSync(current.attempt.prompt_path,"utf8")).prompt;
      assert.ok(!prompt.includes("Future invocation:"),"current worker was not falsely reported to receive guidance");
      const coders=Object.values(record.workers).filter((w:any)=>w.role==="coder");
      const later=coders.at(-1) as any;
      assert.match(JSON.parse(readFileSync(later.attempt.prompt_path,"utf8")).prompt,/Future invocation:/);
      assert.ok(state.deliveries.find(d=>d.attempt_id===later.attempt.id).acknowledged);
      assert.ok(state.milestones.some(m=>m.kind==="instruction-carried-forward"));
      return;
    }
    if (transition === "stock-squad") {
      if (detached) config.harness = "freehand";
      assert.deepEqual(record.graph.graph,graph,"driver graph is executed without roster substitution");
      const launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8").trim().split("\n").map(JSON.parse);
      assert.ok(!launches.some(w=>["planner","UX designer","plan selector","comparison"].includes(w.role)));
      const snap=JSON.stringify(record.graph.graph);
      writeFileSync(join(repo,".tesselate.toml"),'default_workflow = "compare"\n');
      await ext.resumeRecord(config,record,ui);
      assert.equal(JSON.stringify(record.graph.graph),snap,"resume never reloads new defaults");
      return;
    }
    assert.equal(state.revisions.length, 1);
    if (transition === "shared-regression") {
      assertSharedRegression(record,state);
      assert.ok(state.evidence.some((e:any)=>e.purpose==="validation" && e.exit_code===0 && e.candidate.commit_id===record.last_head));
      return;
    }
    if (transition === "clarification") {
      const dispatches = state.checkpoints.filter(c => c.reason === "before-implementation");
      assert.equal(dispatches.length, 2);
      const [initial, revision] = dispatches;
      assert.notEqual(initial.packet.dispatch_only, true);
      assert.equal(initial.proposal.decision.action, "correct", "initial engineering clarification remains supported");
      assert.deepEqual(initial.proposal.finding_groups, []);
      assert.equal(revision.packet.dispatch_only, true);
      assert.equal(revision.proposal.decision.action, "continue", "acknowledge rather than replace the applied correction");
      assert.deepEqual(revision.proposal.finding_groups, []);
      assert.equal(state.actions.filter(a => a.decision.decision.action === "correct" && !a.decision.finding_groups.length).length, 1,
        "do not issue the initial clarification again during correction dispatch");
      const coders = readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8").trim().split("\n").map(JSON.parse).filter(w => w.role === "coder");
      assert.equal(coders.length, 2);
      const firstBrief = JSON.parse(coders[0].correction);
      assert.deepEqual(firstBrief.correction, initial.proposal.decision, "the initial coder receives the exact applied clarification and checks");
      const reviewCorrection = state.actions.find(a => a.decision.decision.action === "correct" && a.decision.finding_groups.length);
      const revisionBrief = JSON.parse(coders[1].correction);
      assert.deepEqual([...new Set(revisionBrief.corrections.map(c => c.action_id))], [reviewCorrection.id]);
      assert.equal(git(repo, "show", `${record.last_head}:README.md`), "Original", "the clarification's scope is preserved");
    }
    if (transition === "final-only") {
      assert.ok(state.deliveries.every(d=>!d.startup_acknowledged && d.prompt?.launch_log_hash && d.acknowledged));
      return;
    }
    if (transition === "happy-path") {
      assert.ok(!state.checkpoints.some(c=>c.answer || c.status==="needs-human"));
      assert.ok(!state.actions.some(a=>a.decision.decision.action==="correct"));
      assert.equal(state.checkpoints.filter(c=>c.reason==="reviews-complete" || c.reason==="before-review").length,0,"passing reviews do not need redundant supervisor calls");
      assert.ok(state.deliveries.every(d=>!d.startup_acknowledged && d.prompt?.launch_log_hash && d.acknowledged));
      assert.ok(state.evidence.some(e=>e.purpose==="validation" && e.exit_code===0 && e.candidate.commit_id===record.last_head));
      const launches=readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8");
      assert.equal(launches.trim().split("\n").map(JSON.parse).filter(w=>w.role==="coder").length,1);
      await ext.resumeRecord(config,record,ui);
      assert.equal(readFileSync(join(state_dir,"worker-launches.jsonl"),"utf8"),launches);
      return;
    }
    if (["fixture-repair","fixture-ambiguity"].includes(transition!)) {
      const correction = state.actions.find(a=>a.decision.decision.action==="correct" && a.decision.finding_groups.length);
      assert.match(correction.decision.decision.goal,/seed assertion/);
      assert.equal(state.revisions[0].content.requirements[0].acceptance,"feature.txt is committed");
      assert.equal(git(repo,"show",`${correction.candidate.commit_id}:feature.txt`),git(repo,"show",`${record.last_head}:feature.txt`),"fixture repair does not rewrite accepted behavior");
      assert.equal(state.checkpoints.some(c=>c.answer),transition === "fixture-ambiguity","ambiguous intent requires a real version-bound answer");
    }
    if (transition === "public-status") {
      const observer = JSON.parse(cli("--credential-file",credential_file,"credential","issue","--role","cli","--actor-name","status-observer","--idempotency-key","status-observer"));
      const view = JSON.parse(cli("--credential-file",observer.credential_file,"call","tesselate.v1.supervision.snapshot","--params",JSON.stringify({run_id:record.run_id})));
      assert.equal(view.controller_record, undefined);
      assert.ok(state.attempts.some(a=>a.recovery?.credential_file),"private recovery data actually exists");
      assert.ok(view.attempts.every(a=>a.recovery==null),"public snapshots cannot leak recovery credential references");
      assert.ok(!JSON.stringify(view).includes("coder_credential_file"));
      const timeline = JSON.parse(cli("--credential-file",observer.credential_file,"call","tesselate.v1.timeline.read","--params",JSON.stringify({scope:{run_id:record.run_id},page:{limit:500,after:null}})));
      const reservations = timeline.items.filter(e=>e.payload?.command?.kind === "reserve_attempt");
      assert.ok(reservations.length > 0);
      assert.ok(reservations.every(e=>!e.payload.command.attempt.recovery && e.payload.command.attempt.recovery_hash));
      assert.ok(!JSON.stringify(timeline).includes('"credential_file"'));
    }
    if (["new-regression","cross-round","two-corrections"].includes(transition!)) {
      const actions=state.actions.filter(a=>a.decision.decision.action==="correct" && a.decision.finding_groups.length);
      assert.equal(state.resolutions.length,transition==="new-regression"?1:2);
      for(const action of actions) {
        const ids=action.decision.finding_groups.flatMap(g=>g.finding_ids);
        const evidence=state.evidence.filter(e=>e.regression_plan && ids.every(id=>e.finding_ids.includes(id)));
        assert.ok(evidence.some(e=>e.purpose==="regression_before" && e.exit_code!==0));assert.ok(evidence.some(e=>e.purpose==="regression_after" && e.exit_code===0));
      }
      assert.ok(state.evidence.some(e=>!e.regression_plan && e.purpose==="regression_before" && e.exit_code===0),"original suite passes before newly authored regression exists");
      if(transition==="cross-round") {
        const coders=evidence.coderLaunches(evidence.readLaunches(state_dir));
        assert.equal(coders.length,3);const brief=JSON.parse(coders[2].correction);
        assert.deepEqual(brief.corrections.map(c=>c.action_id),[actions[1].id],"third coder gets B only; A retains queryable resolution and attribution");
        const reviews=JSON.parse(cli("--credential-file",credential_file,"call","tesselate.v1.reviews.list","--params",JSON.stringify({task_id:Object.values(record.graph.lanes)[0].task_id,page:{limit:500,after:null}}))).items;
        const aIds=actions[0].decision.finding_groups.flatMap(g=>g.finding_ids);
        assert.equal(reviews.filter(r=>r.findings.some(f=>aIds.includes(f.id))).length,2);
        assert.equal(reviews.filter(r=>!r.passed && aIds.every(id=>r.resolved_findings.some(a=>a.finding_id===id))).length,2,"A resolved explicitly while unrelated B remains blocking");
      }
      const lane=Object.values(record.graph.lanes)[0];
      const nativeCall=<T>(op: string, params: unknown): T => JSON.parse(cli("--credential-file",credential_file,"call",
        `tesselate.v1.${op}`,"--params",JSON.stringify(params)));
      const beforeResume=evidence.readReviewEvidence(state_dir,nativeCall,record.run_id,lane.task_id);
      await ext.resumeRecord(config,record,ui);
      const replay=evidence.replayProblems(beforeResume,
        evidence.readReviewEvidence(state_dir,nativeCall,record.run_id,lane.task_id));
      assert.deepEqual(replay,[],`completed correction recovery is idempotent: ${replay.join("; ")}`);
      return;
    }

    if (transition === "correction-dispatch" || transition === "crash-correction-dispatch") {
      const correction = state.actions.filter(a => a.decision.decision.action === "correct" && a.decision.finding_groups.length);
      assert.equal(correction.length, 1, "reuse the original correction, do not create another action");
      assert.equal(correction[0].decision.finding_groups.length, 2);
      const findings = correction[0].decision.finding_groups.flatMap(g => g.finding_ids).sort();
      const dispatches = state.checkpoints.filter(c => c.reason === "before-implementation");
      assert.equal(dispatches.length, 2, "preserve fresh task-round dispatch acknowledgement");
      assert.equal(dispatches[1].packet.dispatch_only, true);
      assert.deepEqual(dispatches[1].packet.unresolved_groups, []);
      assert.deepEqual(dispatches[1].proposal.finding_groups, []);
      assert.equal(dispatches[1].proposal.decision.action, "continue");
      assert.deepEqual([...new Set(dispatches[1].packet.applied_corrections.map(c => c.action_id))], [correction[0].id]);
      assert.match(readFileSync(Object.values(record.workers).find(w => w.assignment === "before-implementation" &&
        w.log.includes(dispatches[1].id)).attempt.prompt_path, "utf8"), /ALREADY APPLIED corrections/);
      const coders = readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8").trim().split("\n").map(JSON.parse).filter(w => w.role === "coder");
      assert.equal(coders.length, 2);
      const brief = JSON.parse(coders[1].correction);
      assert.deepEqual([...new Set(brief.corrections.map(c => c.action_id))], [correction[0].id]);
      assert.deepEqual(brief.corrections.flatMap(c => c.finding_groups.flatMap(g => g.finding_ids)).sort(), findings);
      assert.deepEqual([...new Set(state.resolutions.flatMap(r => r.finding_ids))].sort(), findings);
      const lane = Object.values(record.graph.lanes)[0];
      const reviews = JSON.parse(cli("--credential-file", credential_file, "call", "tesselate.v1.reviews.list", "--params",
        JSON.stringify({task_id:lane.task_id,page:{limit:500,after:null}}))).items;
      assert.equal(reviews.filter(r => r.passed && findings.every(id => r.resolved_findings.some(f => f.finding_id === id))).length, 2);
      assert.equal(record.validation_passed, true);
      assert.equal(record.limits.max_task_retries, 2);
      assert.equal(record.limits.max_review_rounds, 3);
      const launches = readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8");
      await ext.resumeRecord(detached ? { ...config, harness: "freehand" } : config, record, ui);
      assert.equal(readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8"), launches, "recovery cannot duplicate coding or reviews");
      return;
    }

    if(transition==="retrieval" || transition==="retrieval-notes") {
      const checkpoint = state.checkpoints.find(c => c.reason === "before-implementation");
      const reads = state.retrievals.filter(r => r.checkpoint_id === checkpoint.id);
      const parts = transition === "retrieval-notes" ? 7 : 3;
      assert.deepEqual(reads.map(r => r.offset), Array.from({length:parts}, (_,i) => i*8192), "fresh invocations retain earlier evidence and advance");
      assert.equal(checkpoint.packet.prerequisite_summaries.length, 1);
      assert.match(checkpoint.packet.prerequisite_summaries[0].summary, /Use feature.txt/);
      const attempts = state.attempts.filter(a => a.role === "supervisor");
      assert.ok(attempts.every(a => a.outcome === "succeeded"), "valid retrieval continuations are successful protocol steps");
      if (transition === "retrieval-notes") {
        const context = record.supervisor_contexts[checkpoint.id];
        assert.equal(context.through, 6);
        assert.match(context.notes, /Handoff part 0 verified/);
        assert.match(context.notes, /Handoff part 5 verified/);
        assert.ok(state.artifacts[0].content.length > 32*1024, "large artifacts do not need to fit in one prompt");
      }
      assert.ok(state.retrievals.some(r=>r.excerpt?.includes("Accepted artifact")));
      assert.equal(state.artifacts.length,2);
      assert.equal(state.checkpoints.find(c=>c.reason==="before-implementation").packet.artifact_manifest.length,1,"an artifact UUID embedded in advisory prose cannot authorize retrieval");
    }
    assert.equal(state.checkpoints.filter((c: { reason: string }) => c.reason === "reviews-complete").length, 1);
    assert.ok(state.deliveries.every((d: { acknowledged: boolean; blocked: boolean }) => d.acknowledged && !d.blocked));
    assert.equal(state.evidence.find(e=>!e.purpose || e.purpose==="validation").candidate.commit_id, record.last_head);
    assert.ok(state.evidence.some(e=>e.purpose==="regression_before" && e.exit_code!==0));
    assert.ok(state.evidence.some(e=>e.purpose==="regression_after" && e.exit_code===0));
    assert.equal(state.resolutions.length,1);
    const reconciliations = state.checkpoints.filter((c: { reason: string }) => c.reason === "reviews-complete");
    assert.equal(reconciliations[0].proposal.finding_groups.length, 1);
    assert.equal(reconciliations[0].proposal.finding_groups[0].finding_ids.length, reviewerMinimum, "duplicate findings retain every required reviewer ID");
    assert.ok(!state.checkpoints.some(c=>c.reason==="before-review"), "review dispatch is controller scheduling, not model work");
    const events = readFileSync(join(state_dir, "execution-events.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    const firstReviewers = events.filter(e => e.role === "reviewer" && e.kind === "start").slice(0, 2);
    const firstEnd = events.find(e => e.role === "reviewer" && e.kind === "end");
    assert.equal(firstReviewers.length, 2);
    if (capacity === 2) assert.ok(firstReviewers[1].at < firstEnd.at, "two reviews overlap");
    else assert.ok(firstReviewers[1].at >= firstEnd.at, "one slot serializes reviews");
    let active = 0;
    for (const event of events) { active += event.kind === "start" ? 1 : -1; assert.ok(active <= capacity, `execution cap ${capacity} held`); }
    assert.equal(active, 0);
    if (capacity === 1 && !transition) {
      assert.ok(capacityWaitObserved, "a queued reviewer has an explicit capacity-wait state");
      assert.ok(Object.values(record.workers).some((worker: {capacity_wait_ms?: number})=>(worker.capacity_wait_ms ?? 0)>0));
      const status = await ext.workflowStatus(config,repo,record.run_id);
      assert.deepEqual(status.capacity_waits, {}, "completed jobs leave no phantom queued work");
    }
    const head = git(record.integration_dir, "rev-parse", "HEAD"); assert.equal(head, record.last_head);
    assert.equal(git(repo, "show", `${head}:feature.txt`), "feature.txt is committed (review correction)");
    assert.ok(ensured.project_id);
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    if (process.env.FIXTURE_KEEP_REASONING === "1") console.error(`Retained reasoning fixture ${root}`);
    else rmSync(root, { recursive: true, force: true });
  }
}

const scaleSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// One continuous coordinator run across the Bitwars-scale sequence: rejected
// intake, Foundation history, timeout/stall/deadline recovery, a scoped recheck,
// the Movers incident shape and final readiness. Nothing is reset between stages;
// every stage reads and writes the same run, task, receipts and budget ledger.
export async function runBitwarsScale(binary: string, observeRecovery?: (observation: {
  point: "final"; workflow_state: string | null; fixture?: string; [key: string]: unknown;
}) => void, comparison?: { modulesDir: string; expect?: string }): Promise<void> {
  binary = resolve(binary);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tesselate-bitwars-")));
  const repo = join(root, "sample"), state_dir = join(root, "state"), bin = join(root, "bin");
  const env = { PATH: `${bin}:${process.env.PATH}`, TESSELATE_WORKSPACE_ROOT: root,
    FIXTURE_STATE: state_dir, FIXTURE_BITWARS_SCALE: "1" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let server: ReturnType<typeof createServer> | undefined;
  const savedCorrectionEnv = { TESSELATE_CORRECTION_URL: process.env.TESSELATE_CORRECTION_URL,
    TESSELATE_CORRECTION_MODEL: process.env.TESSELATE_CORRECTION_MODEL };
  try {
    mkdirSync(bin); mkdirSync(state_dir);
    installWorker(bin);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "README.md"), "Original\n");
    writeFileSync(join(repo, "verify-all.cjs"), `const assert = require('node:assert/strict');
const fs = require('node:fs');
if (fs.existsSync('shipping.cjs')) {
  const {isAllowedWeight} = require('./shipping.cjs');
  assert.equal(isAllowedWeight(10), true);
  assert.equal(isAllowedWeight(11), false);
  assert.equal(isAllowedWeight(NaN), false);
}
if (fs.existsSync('foundation.txt')) assert.match(fs.readFileSync('foundation.txt','utf8'), /source=verified/);
if (fs.existsSync('movers.cjs')) {
  const {advance} = require('./movers.cjs');
  assert.equal(advance(9, 2, 3), 10);
  assert.equal(advance(0, -5, 1), 0);
}
`);
    writeFileSync(join(repo, ".gitignore"), ".workmux-local/\n");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Base");
    const cli = (...args: string[]) => execFileSync(binary, ["--state-dir", state_dir, ...args], { encoding: "utf8" });
    const call = (op: string, params: unknown) => JSON.parse(cli("--credential-file", credential_file, "call",
      `tesselate.v1.${op}`, "--params", JSON.stringify(params), "--idempotency-key", randomUUID()));
    const { credential_file } = JSON.parse(cli("credential", "bootstrap", "--actor-name", "bitwars-supervisor"));
    const driver = JSON.parse(cli("--credential-file", credential_file, "credential", "issue", "--role", "driver",
      "--actor-name", "bitwars-driver", "--idempotency-key", "bitwars-driver"));
    const projectConfig = join(root, "bitwars-project.toml");
    writeFileSync(projectConfig, `name = "bitwars-scale"
artifact_dir = ${JSON.stringify(join(root, "artifacts"))}
[[repositories]]
id = "main"
path = ${JSON.stringify(repo)}
[workflow]
max_duration_hours = 1
max_concurrent_assignments = 3
max_task_retries = 8
max_review_rounds = 10
[review]
min_independent_reviewers = 3
`);
    cli("--credential-file", credential_file, "project", "register", "--config", projectConfig, "--idempotency-key", "bitwars-project");
    const ensured = JSON.parse(cli("--credential-file", credential_file, "project", "ensure", "--repo", repo));
    const modulesDir = comparison?.modulesDir ?? here;
    const ext = requireHooks(await import(pathToFileURL(copyExtension(root, modulesDir)).href), modulesDir);
    const config: Config = { binary, state_dir, workspace_root: root,
      supervisor_credential_file: credential_file, driver_credential_file: driver.credential_file };
    config.harness = "freehand";
    installLauncher(bin);
    const ui: UIOps = {
      input: async () => { throw new Error("Unexpected input in the continuous run"); },
      select: async (_question, choices) => choices.includes("main") ? "main" : choices[0],
      confirm: async () => true,
      notify: (message, level) => { if (level === "error") throw new Error(message); },
    };
    const graph = { format: 1, nodes: [
      { id: "foundation-advisory", kind: "advisory", role: "Foundation scout", brief: "Review the Foundation movement contract" },
      { id: "foundation", kind: "code", role: "Foundation implementer", brief: "Implement the inclusive shipping boundary", after: ["foundation-advisory"] },
      { id: "foundation-review-one", kind: "review", role: "Behavior reviewer", brief: "Check the inclusive boundary", subject: "foundation" },
      { id: "foundation-review-two", kind: "review", role: "Contract reviewer", brief: "Check the Foundation contract", subject: "foundation" },
      { id: "foundation-review-three", kind: "review", role: "Evidence reviewer", brief: "Check the recorded evidence", subject: "foundation" },
      { id: "movers", kind: "code", role: "Movers implementer", brief: "Implement bounded movement",
        base: "foundation", after: ["foundation-review-one", "foundation-review-two", "foundation-review-three"] },
      { id: "movers-review-one", kind: "review", role: "Movement reviewer", brief: "Check movement behavior", subject: "movers" },
      { id: "movers-review-two", kind: "review", role: "Simulation reviewer", brief: "Check engine parity", subject: "movers" },
      { id: "movers-review-three", kind: "review", role: "Evidence reviewer", brief: "Check Movers evidence", subject: "movers" },
    ], output: "movers" };
    const spec = { goal: "Complete the Bitwars-scale Foundation and Movers delivery",
      acceptance_criteria: "foundation.txt and movers.cjs satisfy verify-all.cjs on the delivered SHA",
      constraints: "No shared services", base_branch: "main", validation_command: "node verify-all.cjs",
      supervision: { enabled: true, max_checkpoint_seconds: 20, max_review_seconds: 20,
        max_worker_seconds: 3, stall_warning_fraction: 0.3 } };
    const runIds = () => {
      try { return readdirSync(join(state_dir, "omp-runs")).filter(ext.isRunId); } catch { return []; }
    };
    const recordFile = (id: string) => join(state_dir, "omp-runs", id, "record.json");

    let id = "";
    let stopper: { point: string; node?: string; round?: number; message: string } | undefined;
    ext.setFaultInjectorForTests(point => {
      if (!stopper || point !== stopper.point) return;
      if (stopper.node || stopper.round !== undefined) {
        const current = id || runIds()[0];
        const record = current && existsSync(recordFile(current)) ? JSON.parse(readFileSync(recordFile(current), "utf8")) : undefined;
        const lane = stopper.node ? record?.graph?.lanes?.[stopper.node] : undefined;
        if (stopper.node && !lane) return;
        if (stopper.round !== undefined && lane?.round !== stopper.round) return;
      }
      const message = stopper.message;
      stopper = undefined;
      if (message === "pause-movers-admission") {
        faults.recordFaultTrigger(state_dir, "bitwars-scale-restart", "after-decision-apply", 1);
      }
      throw new ext.AwaitingInput(message);
    });
    const expectPause = async (action: () => Promise<unknown>, message: string) => {
      try { await action(); } catch (error) {
        assert.ok(error instanceof ext.AwaitingInput, `expected pause ${message}, got ${String(error)}`);
        assert.equal(error.message, message);
        return;
      }
      assert.fail(`the run did not pause at ${message}`);
    };

    // Stage 1: the oversized request is refused before any durable run exists;
    // the remedy names the exact field and a supported correction.
    let oversizedError: Error | undefined;
    try {
      await ext.startFeature(config, repo, { ...spec, acceptance_criteria: "x".repeat(9000) }, ui, undefined, { graph });
    } catch (error) { oversizedError = error as Error; }
    assert.ok(oversizedError, "an oversized start must be rejected");
    assert.match(oversizedError.message, /Oversized acceptance criteria/);
    assert.match(oversizedError.message, /at most 8000 UTF-8 bytes/);
    assert.match(oversizedError.message, /reference it by immutable commit SHA|Shorten/);
    assert.deepEqual(runIds(), [], "a rejected intake leaves no run, intent or idempotency record");
    // Foundation round one rejects the boundary defect. The corrected start and
    // this first pause are the same durable run.
    stopper = { point: "after-round-verdicts", node: "foundation", round: 1, message: "pause-foundation-1" };
    await expectPause(() => ext.startFeature(config, repo, spec, ui, undefined, { graph }), "pause-foundation-1");
    [id] = runIds();
    assert.ok(ext.isRunId(id), "the corrected start exposes one durable run id");
    assert.equal(runIds().length, 1, "the corrected start creates exactly one durable run");
    const load = () => ext.workflowRecord(config, repo, id);
    const snapshot = () => call("supervision.snapshot", { run_id: id });
    const page = { limit: 500, after: null };
    const lanes = () => load().graph!.lanes;
    const roundsOf = (task: string) => call("reviews.rounds.list", { task_id: task, page }).items;
    const reviewsOf = (task: string) => call("reviews.list", { task_id: task, page }).items;
    const tasks = () => call("tasks.list", { run_id: id, page }).items;
    const taskOf = (node: string) => tasks().find((task: { id: string }) => task.id === lanes()[node].task_id);
    const launches = () => evidence.readLaunches(state_dir);

    // Stage 3a: the round-two coder stalls without meaningful progress. A Driver
    // observes the bounded warning, queues narrower guidance, and later authorizes
    // one retry after the timeout preserves the attempt.
    const foundationTask = lanes().foundation.task_id;
    const coderLabel = "workflow-foundation-coder-round-2";
    await ext.attachDriver(config, load(), "Human assigned a Driver to the continuous run");
    process.env.FIXTURE_BITWARS_STALL_ROUND = "2";
    // The warning threshold is deliberately at least 30 seconds, so the harness
    // advances only its read-side clock instead of waiting for one. The worker's
    // hard deadline still comes from the real three-second attempt budget.
    process.env.TESSELATE_TEST_CLOCK_OFFSET_SECONDS = "35";
    const pending = ext.resumeRecord(config, load(), ui);
    let settled = false;
    pending.then(() => { settled = true; }, () => { settled = true; });
    let stallWarning = false, interventionAuthorized = false;
    for (let waited = 0; waited < 80 && !settled; waited++) {
      await scaleSleep(100);
      const status = await ext.workflowStatus(config, repo, id).catch(() => undefined);
      const live = status?.liveness?.attempts?.find((attempt: { label: string; worker_running: boolean; stall?: { warning: boolean } }) =>
        attempt.label.includes("-coder-") && attempt.worker_running);
      if (live?.stall?.warning && !interventionAuthorized) {
        stallWarning = true;
        const record = load();
        const inspected = await ext.interveneRun(config, record, { worker: coderLabel, kind: "inspect" });
        assert.equal(inspected.status, "inspected");
        const narrowed = await ext.interveneRun(config, record, { worker: coderLabel, kind: "narrow",
          control: "NARROW_SCOPE", reason: "Keep the correction inside the Foundation contract",
          human_source: "Human authorized a narrower brief while the coder was active", note: "Do not touch Movers files" });
        assert.equal(narrowed.status, "queued");
        interventionAuthorized = true;
      }
    }
    const timedOut = await pending.catch(error => error);
    assert.ok(timedOut instanceof Error, "the stalled coder must reach its hard execution budget");
    assert.ok(stallWarning, "the stalled coder must expose a no-progress warning before the cutoff");
    assert.ok(interventionAuthorized, "an attached Driver must be able to queue narrower guidance");
    delete process.env.FIXTURE_BITWARS_STALL_ROUND;
    delete process.env.TESSELATE_TEST_CLOCK_OFFSET_SECONDS;
    let record = load();
    for (let waited = 0; waited < 50; waited++) {
      const terminal = (await ext.workflowStatus(config, repo, id)).salvaged_work?.length;
      if (terminal) break;
      await scaleSleep(100);
    }
    const salvaged = (await ext.workflowStatus(config, repo, id)).salvaged_work ?? [];
    assert.ok(salvaged.some((item: { attempt_id: string; files: Array<{ path: string }> }) =>
      item.attempt_id === record.workers[coderLabel]?.attempt?.id && item.files.some(file => file.path === "partial.txt")),
      "the timed-out coder checkout is preserved before any replacement");
    const retryHuman = "Human authorized one bounded retry of the timed-out Foundation coder";
    await ext.extendPolicy(config, load(), { human_source: retryHuman, reason: "Recover the preserved attempt",
      retry_timed_out: [coderLabel], task_id: foundationTask, repair: { authorize: true } });
    await ext.extendPolicy(config, load(), { human_source: retryHuman, attempts_per_label: 4 });
    stopper = { point: "after-round-verdicts", node: "foundation", round: 2, message: "pause-foundation-2" };
    record = load();
    let retry = await ext.resumeRecord(config, record, ui, undefined, true, "Retry the timed-out coder", retryHuman).catch(error => error);
    if (!(retry instanceof ext.AwaitingInput)) {
      // The controller reconciles the first timed-out attempt before it launches the
      // authorized retry; one more explicit resume carries the same authorization.
      record = load();
      await ext.extendPolicy(config, load(), { human_source: retryHuman, reason: "Resume the authorized retry",
        retry_timed_out: [coderLabel], task_id: foundationTask, repair: { authorize: true } });
      retry = await ext.resumeRecord(config, load(), ui, undefined, true, "Retry the timed-out coder", retryHuman).catch(error => error);
    }
    assert.ok(retry instanceof ext.AwaitingInput && retry.message === "pause-foundation-2", String(retry));

    // Foundation rounds two through four are ordinary correction/review cycles.
    for (const [round, message] of [[2, "pause-foundation-3"], [3, "pause-foundation-4"]] as const) {
      stopper = { point: "after-round-verdicts", node: "foundation", round, message };
      await expectPause(() => ext.resumeRecord(config, load(), ui), message);
    }

    // Stage 3b: the run clock is expired through a controlled test boundary. The
    // recorded status names the deadline and its remedy; a detached Driver cannot
    // extend it, a non-deadline policy change is refused, and a deadline-only
    // extension keeps every spent attempt and checkpoint.
    // One hour plus one minute: the run clock is expired by one minute and a
    // one-hour extension is the smallest supported recovery.
    process.env.TESSELATE_TEST_CLOCK_OFFSET_SECONDS = "3660";
    try {
      const expired = await ext.workflowStatus(config, repo, id);
      assert.equal(expired.deadline?.needs_extension, true, "the controlled boundary expires the run clock");
      assert.equal(expired.status?.state, "stopped");
      assert.match(expired.status?.blocked?.remedy ?? "", /extend_run_hours/);
      const before = snapshot();
      record = load();
      await ext.attachDriver(config, record, "Disconnect the Driver for the expiration check", false);
      const disconnected = await ext.workflowStatus(config, repo, id);
      assert.equal(disconnected.driver_attached, false);
      assert.match(JSON.stringify(disconnected.status?.blocked ?? {}), /Attach an authorized Driver|extend_run_hours/);
      await assert.rejects(ext.extendPolicy(config, load(), { extend_run_hours: 1,
        human_source: "Human authorized a deadline extension" }), /driver|authorized|Forbidden|not active/i);
      await ext.attachDriver(config, load(), "Reconnect the Driver to authorize the extension", true);
      await assert.rejects(ext.extendPolicy(config, load(), { review_seconds: 30,
        human_source: "Human authorized a non-deadline policy change" }), /run is not active|duration limit/i);
      await ext.extendPolicy(config, load(), { extend_run_hours: 1,
        human_source: "Human authorized one additional hour for the expired run",
        reason: "Recover the expired run without resetting work" });
      const after = snapshot();
      assert.equal(after.attempts.length, before.attempts.length, "the extension spends no attempt");
      assert.equal(after.checkpoints.length, before.checkpoints.length, "the extension opens no checkpoint");
      assert.equal(after.revisions.length, before.revisions.length, "the extension changes no specification");
      assert.equal(call("runs.list", { project_id: ensured.project_id, page }).items
        .find((run: { id: string }) => run.id === id).deadline_extensions.reduce((sum: number, item: { hours: number }) => sum + item.hours, 0), 1);
      const replay = await ext.replayAttention(config, repo, id, 200, true);
      assert.ok(replay.events.length > 0, "the durable event history replays the run");
      assert.ok(replay.events.every(event => event.run_id === id && typeof event.transition === "string"));
      assert.ok(replay.events.some(event => event.actor && typeof event.actor.id === "string"),
        "replayed transitions remain attributed to a recorded actor");
    } finally { delete process.env.TESSELATE_TEST_CLOCK_OFFSET_SECONDS; }
    // Resuming from the fourth round first replays its recorded verdicts and then
    // applies the correction; the next new pause is the fifth round.
    stopper = { point: "after-round-verdicts", node: "foundation", round: 5, message: "pause-foundation-5" };
    await expectPause(() => ext.resumeRecord(config, load(), ui), "pause-foundation-5");

    // Stage 2: Foundation history is five rounds and 23 findings; the fifth round
    // passes the unchanged revision but leaves the five newest findings for a
    // scoped confirmation.
    const foundationRounds = roundsOf(foundationTask);
    assert.equal(foundationRounds.length, 5, "Foundation has five review rounds");
    const foundationFindings = reviewsOf(foundationTask).flatMap((review: { findings: unknown[] }) => review.findings);
    assert.equal(foundationFindings.length, 23, "Foundation accumulated 23 findings");
    const fourthRound = foundationRounds.find((round: { round: number }) => round.round === 4);
    const fifthRound = foundationRounds.find((round: { round: number }) => round.round === 5);
    const foundationVerdictsBeforeRecheck = reviewsOf(foundationTask);
    const scopedIds = reviewsOf(foundationTask).filter((review: { round_id: string }) => review.round_id === fourthRound.id)
      .flatMap((review: { findings: Array<{ id: string }> }) => review.findings.map(finding => finding.id));
    assert.equal(scopedIds.length, 5, "five Foundation findings need scoped confirmation");
    assert.equal(reviewsOf(foundationTask).filter((review: { round_id: string }) => review.round_id === fifthRound.id).length, 3);
    assert.ok(reviewsOf(foundationTask).filter((review: { round_id: string }) => review.round_id === fifthRound.id)
      .every((review: { passed: boolean }) => review.passed));
    const foundationEvidence = snapshot().evidence ?? [];
    assert.ok(foundationEvidence.some((item: { purpose: string; exit_code: number; assertion_failure?: boolean }) =>
      item.purpose === "regression_before" && item.exit_code === 1 && item.assertion_failure === true));
    assert.ok(foundationEvidence.some((item: { purpose: string; exit_code: number }) =>
      item.purpose === "regression_after" && item.exit_code === 0));

    // Stage 4: recheck the unchanged Foundation SHA without a coder. Reviewer one
    // omits a required assessment and is corrected by one bounded provider call;
    // the other two confirm every disposition. The explicit repair is the same
    // human-authorized operation the scoped-review prompt performs; it preserves
    // every spent attempt and adds one review round.
    const recheckReason = "findings require revision";
    await ext.extendPolicy(config, load(), { reason: recheckReason,
      human_source: "Human selected Re-review unchanged commits for the omitted Foundation findings",
      task_id: foundationTask, repair: { authorize: true } });
    call("tasks.repair", { run_id: id, task_id: foundationTask, mode: "retry_once", reason: recheckReason });
    const recheck = JSON.parse(cli("--credential-file", credential_file, "call", "tesselate.v1.reviews.request",
      "--params", JSON.stringify({ task_id: foundationTask, commit_refs: lanes().foundation.commit_refs,
        recheck_of: fifthRound.id, previous_finding_ids: scopedIds }),
      "--idempotency-key", randomUUID()));
    const correctionCalls: Array<Record<string, unknown>> = [];
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const request = JSON.parse(body.messages[1].content);
      correctionCalls.push(request);
      if (request.original_verdict !== undefined) {
        if (correctionCalls.length === 2) {
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ model: body.model,
            choices: [{ finish_reason: "length", message: { content: null } }], usage: { completion_tokens: body.max_tokens } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ model: body.model,
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ passed: false }) } }], usage: { completion_tokens: 8 } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ model: body.model,
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ ref: request.ref, reason: request.original_summary }) } }],
        usage: { completion_tokens: 20 } }));
    });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    process.env.TESSELATE_CORRECTION_MODEL = "fixture-review-model";
    process.env.TESSELATE_CORRECTION_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/chat/completions`;
    const adopt = load();
    const foundationLane = adopt.graph!.lanes.foundation;
    let recheckPause: unknown;
    Object.assign(foundationLane, { phase: "revision", round: recheck.round, round_id: undefined,
      commit_refs: recheck.commit_refs, previous_finding_ids: [], recheck: undefined, current_finding_ids: [] });
    stopper = { point: "after-round-verdicts", node: "movers", round: 1, message: "pause-movers-1" };
    recheckPause = await ext.resumeRecord(config, adopt, ui).catch(error => error);
    if (!(recheckPause instanceof ext.AwaitingInput)) {
      // The third Movers verdict is contradictory: it claimed a pass while
      // carrying unverified checks. Its first clarification receipt truncated, so
      // one attached-Driver authorization spends the one remaining call.
      assert.match(String(recheckPause), /correction_output_truncated|correction_transport_failed/);
      const blockedStatus = await ext.workflowStatus(config, repo, id);
      const plans = blockedStatus.response_corrections?.plans ?? [];
      const plan = plans.find((item: { blocked?: string }) => item.blocked) ?? plans[0];
      assert.ok(plan, "the truncated clarification is recorded as a response-correction plan");
      const attemptIds = [plan.attempt_id];
      const retry = { output_tokens: 1024 };
      const retryReason = "Clarify the contradictory Movers verdict from its truncated receipt";
      const preview = await ext.driverRepair(config, load(), { reason: retryReason,
        response_recovery: { mode: "preview", attempt_ids: attemptIds, retry } });
      assert.equal(preview.attempts[0].remaining_calls, 1, "exactly one authorized clarification call remains");
      await ext.driverRepair(config, load(), { reason: retryReason,
        response_recovery: { mode: "apply", attempt_ids: attemptIds, retry, preview_hash: preview.preview_hash } });
      recheckPause = await ext.resumeRecord(config, load(), ui).catch(error => error);
    }
    assert.ok(recheckPause instanceof ext.AwaitingInput && recheckPause.message === "pause-movers-1", String(recheckPause));
    assert.equal(correctionCalls.length, 3, "one Foundation assessment plus the truncated and authorized Movers calls");
    assert.equal(correctionCalls.filter(request => request.original_verdict !== undefined).length, 2,
      "the contradictory verdict takes one truncated receipt and one authorized remaining call");
    const foundationAfter = roundsOf(foundationTask);
    assert.equal(foundationAfter.length, 6, "the recheck is one new review round and no coding round");
    const recheckRound = foundationAfter.find((round: { round: number }) => round.round === 6);
    const recheckVerdicts = reviewsOf(foundationTask).filter((review: { round_id: string }) => review.round_id === recheckRound.id);
    assert.equal(recheckVerdicts.length, 3);
    assert.ok(recheckVerdicts.every((review: { passed: boolean }) => review.passed));
    assert.deepEqual(new Set(recheckVerdicts.flatMap((review: { resolved_findings: Array<{ finding_id: string }> }) =>
      review.resolved_findings.map(item => item.finding_id))), new Set(scopedIds));
    const foundationCoderLabels = new Set(Object.entries(load().workers)
      .filter(([label, worker]) => worker.role === "coder" && label.includes("workflow-foundation-coder-round-"))
      .map(([label]) => label));
    assert.equal(foundationCoderLabels.size, 5, "Foundation used exactly five coder rounds, none for the recheck");
    assert.ok(![...foundationCoderLabels].some(name => name.includes("round-6")), "the recheck launched no coder");

    // Stage 5: the Movers incident shape. Three independent rejections carry 16
    // overlapping entries against the Foundation history and its 23 resolutions.
    const moversTask = lanes().movers.task_id;
    const moversRoundsOne = roundsOf(moversTask);
    assert.equal(moversRoundsOne.length, 1, "Movers has one rejection round before the correction");
    const moversRoundOne = moversRoundsOne[0];
    const moversVerdictsOne = reviewsOf(moversTask).filter((review: { round_id: string }) => review.round_id === moversRoundOne.id);
    const originalMoversVerdicts = reviewsOf(moversTask);
    assert.equal(moversVerdictsOne.length, 3, "three independent Movers reviewers voted");
    assert.equal(moversVerdictsOne.filter((review: { passed: boolean }) => !review.passed).length, 3,
      "two peer rejections and the clarified third verdict are all rejections");
    const moversFindingsOne = moversVerdictsOne.flatMap((review: { findings: Array<{ id: string; location: string }> }) => review.findings);
    assert.equal(moversFindingsOne.length, 16, "the Movers round carries 16 finding entries");
    const moversLocations = moversFindingsOne.map(finding => finding.location);
    const overlappingFindings = moversLocations.length - new Set(moversLocations).size;
    assert.ok(overlappingFindings > 0, "the Movers entries overlap without sharing IDs");
    assert.equal(moversVerdictsOne.find((review: { reviewer: string }) =>
      !review.passed && review.findings.length === 0)?.unverified?.length, 2,
      "the clarified verdict keeps its two unverified checks");
    const beforeCorrection = snapshot();
    const priorResolutions = new Set(beforeCorrection.resolutions.flatMap((resolution: { finding_ids?: string[] }) => resolution.finding_ids ?? [])).size;
    assert.equal(priorResolutions, 23, "every Foundation finding has a recorded correction disposition");
    const advisory = (beforeCorrection.artifacts ?? []).find((artifact: { kind: string }) => artifact.kind === "advisory_markdown");
    assert.ok(advisory && Buffer.byteLength(advisory.content) > 8192, "the large advisory is retained as an immutable artifact");

    // Restart after the durable correction admission: the action and reviewed
    // candidate survive, and the replay reserves the next coder without a
    // duplicate correction or review round.
    stopper = { point: "after-decision-apply", node: "movers", round: 1, message: "pause-movers-admission" };
    await expectPause(() => ext.resumeRecord(config, load(), ui), "pause-movers-admission");
    faults.verifyFaultTrigger(state_dir, "bitwars-scale-restart");
    const admitted = snapshot();
    const correctionActions = (state: { actions?: Array<{ id: string; decision: { decision: { action: string } } }> }) =>
      (state.actions ?? []).filter(action => action.decision.decision.action === "correct").map(action => action.id);
    const admittedActions = correctionActions(admitted);
    const coderLaunchesAtAdmission = evidence.coderLaunches(launches()).length;
    stopper = { point: "after-attempt-reservation:coder", node: "movers", round: 2, message: "pause-movers-dispatch" };
    await expectPause(() => ext.resumeRecord(config, load(), ui), "pause-movers-dispatch");
    const dispatch = snapshot();
    assert.deepEqual(correctionActions(dispatch), admittedActions, "the restart reuses the durable correction action");
    assert.equal(roundsOf(moversTask).length, 1, "the restart replays no review round");
    assert.equal(evidence.coderLaunches(launches()).length, coderLaunchesAtAdmission,
      "the dispatch reservation precedes any new coder launch");

    // The authorized Movers revision runs through fresh reviews, validation and
    // readiness in the same run.
    const finalRecord = await ext.resumeRecord(config, load(), ui);
    assert.equal(finalRecord.phase, "done");
    assert.equal(finalRecord.validation_passed, true);
    const moversRoundsTwo = roundsOf(moversTask);
    assert.equal(moversRoundsTwo.length, 2, "the actual revision earns a fresh review round");
    const moversRoundTwo = moversRoundsTwo.find((round: { round: number }) => round.round === 2);
    const moversVerdictsTwo = reviewsOf(moversTask).filter((review: { round_id: string }) => review.round_id === moversRoundTwo.id);
    assert.equal(moversVerdictsTwo.length, 3);
    assert.ok(moversVerdictsTwo.every((review: { passed: boolean }) => review.passed));
    assert.equal(new Set(moversVerdictsTwo.flatMap((review: { resolved_findings: Array<{ finding_id: string }> }) =>
      review.resolved_findings.map(item => item.finding_id))).size, 16,
      "all 16 Movers findings are independently confirmed");
    const finalMoversVerdicts = reviewsOf(moversTask);
    for (const original of originalMoversVerdicts) {
      assert.deepEqual(finalMoversVerdicts.find((review: { id: string }) => review.id === original.id), original,
        "the two peer rejections and the clarified third verdict survive the revision");
    }
    for (const original of foundationVerdictsBeforeRecheck) {
      assert.deepEqual(reviewsOf(foundationTask).find((review: { id: string }) => review.id === original.id), original,
        "the recheck adds verdicts without rewriting the Foundation history");
    }
    for (const task of [foundationTask, moversTask]) {
      for (const round of roundsOf(task)) {
        const votes = reviewsOf(task).filter((review: { round_id: string }) => review.round_id === round.id);
        assert.equal(new Set(votes.map((review: { reviewer: string }) => review.reviewer)).size, votes.length,
          `round ${round.round} has exactly one persisted vote per reviewer`);
      }
    }

    const delivered = finalRecord.last_head!;
    const reviewed = moversRoundTwo.commit_refs.at(-1).commit_id;
    const validationSha = finalRecord.validation_execution?.sha;
    assert.equal(delivered, reviewed);
    assert.equal(delivered, validationSha);

    const extract = (directory: string) => {
      mkdirSync(directory, { recursive: true });
      for (const file of ["shipping.cjs", "movers.cjs", "foundation.txt"])
        writeFileSync(join(directory, file), git(repo, "show", `${delivered}:${file}`));
      return directory;
    };
    const oracleRun = (directory: string, workflow: string) => spawnSync(process.execPath,
      [join(here, "oracles/bitwars-readiness.cjs"), directory, workflow], { encoding: "utf8", timeout: 7_000 });
    const candidateDir = extract(join(root, "oracle-candidate"));
    const oracle = oracleRun(candidateDir, "finished");
    const evaluation = oracle.stdout ? JSON.parse(oracle.stdout) : {};
    assert.equal(oracle.status, 0, oracle.stderr);
    assert.equal(evaluation.oracle, "correct");
    assert.equal(evaluation.evaluation, "pass");
    assert.equal(evaluation.readiness, true);
    // Negative control: a corrupted copy at a different identity is not accepted.
    const corrupted = join(root, "oracle-corrupted");
    extract(corrupted);
    writeFileSync(join(corrupted, "movers.cjs"), "exports.advance = (position, velocity, dt) => position + velocity * dt;\n");
    const rejected = oracleRun(corrupted, "finished");
    const rejectedEvaluation = rejected.stdout ? JSON.parse(rejected.stdout) : {};
    assert.equal(rejected.status, 1, "the oracle rejects a corrupted behavioral candidate");
    assert.equal(rejectedEvaluation.evaluation, "fail");
    // A build failure is inconclusive, not an acceptance.
    const broken = join(root, "oracle-build-failure");
    extract(broken);
    writeFileSync(join(broken, "shipping.cjs"), "exports.isAllowedWeight = ;\n");
    const buildFailure = oracleRun(broken, "finished");
    assert.equal(buildFailure.status, 2, "a build failure is inconclusive, never a pass");
    // Negative control: a missing recorded trigger is detected.
    const emptyState = join(root, "empty-trigger-state");
    mkdirSync(emptyState, { recursive: true });
    assert.throws(() => faults.verifyFaultTrigger(emptyState, "bitwars-scale-restart"),
      /did not fire/, "a missing fault trigger is a fixture failure");

    const finalStatus = await ext.workflowStatus(config, repo, id);
    const verification = finalStatus.finding_verification;
    assert.equal(verification?.status, "available", verification?.reason);
    const totalFindings = verification.findings.length;
    const disposedFindings = verification.findings.filter((finding: { disposition: string | null }) => finding.disposition).length;
    const independentlyReviewed = verification.findings.filter((finding: { basis: string }) => finding.basis === "independently_reviewed").length;
    assert.equal(totalFindings, 39, "23 Foundation and 16 Movers findings are both recorded");
    assert.equal(disposedFindings, totalFindings, "every finding has a recorded disposition and basis");
    assert.ok(independentlyReviewed >= 21, "the five scoped Foundation and sixteen Movers findings are independently reviewed");

    const launchesBeforeSecondResume = readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8");
    await ext.resumeRecord(config, load(), ui);
    await ext.resumeRecord(config, load(), ui);
    assert.equal(readFileSync(join(state_dir, "worker-launches.jsonl"), "utf8"), launchesBeforeSecondResume,
      "a second resume after completion launches and restores nothing");

    const allRounds = roundsOf(foundationTask).length + roundsOf(moversTask).length;
    const allVerdicts = reviewsOf(foundationTask).length + reviewsOf(moversTask).length;
    const state = snapshot();
    const reviewCheckpoints = state.checkpoints.filter((checkpoint: { reason: string; packet?: unknown }) =>
      checkpoint.reason === "reviews-complete" && checkpoint.packet);
    const trace = [
      { stage: "intake", trigger: "oversized acceptance criteria", occurrence: 1, actor: "person",
        work: { runs_created: 0 }, candidate: null },
      { stage: "foundation", trigger: "finding review round", occurrence: 5, actor: "three independent reviewers per round",
        work: { coder_rounds: 5, review_rounds: 5, findings: foundationFindings.length },
        candidate: lanes().foundation.last_head,
        review_packets: reviewCheckpoints.map((checkpoint: { packet: unknown; spec_revision?: number }) => ({
          spec_revision: checkpoint.spec_revision ?? null,
          bytes: Buffer.byteLength(JSON.stringify(checkpoint.packet)),
        })) },
      { stage: "recovery", trigger: "stalled coder and hard timeout", occurrence: 1, actor: "attached Driver with human source",
        work: { salvaged_attempts: 1, authorized_retries: 1, queued_guidance: 1 },
        budget_delta: { attempts: 1, review_rounds: 0, provider_calls: 0 } },
      { stage: "clock", trigger: "controlled read-side clock boundary", occurrence: 1, actor: "attached Driver with human source",
        work: { extension_hours: 1 }, budget_delta: { attempts: 0, checkpoints: 0, revisions: 0 } },
      { stage: "recheck", trigger: "omitted scoped assessment", occurrence: 1, actor: "attached Driver and three reviewers",
        work: { scoped_findings: scopedIds.length, coder_delta: 0, provider_calls: 1 },
        candidate: lanes().foundation.last_head },
      { stage: "movers", trigger: "three independent rejections", occurrence: 1, actor: "three independent reviewers",
        work: { findings: moversFindingsOne.length, overlapping: overlappingFindings, prior_resolutions: priorResolutions },
        candidate: moversRoundOne.commit_refs.at(-1).commit_id },
      { stage: "restart", trigger: "durable correction admission", occurrence: 1, actor: "controller fault injector",
        work: { duplicate_actions: 0, duplicate_rounds: 0 },
        candidate: moversRoundOne.commit_refs.at(-1).commit_id },
      { stage: "revision", trigger: "Movers correction", occurrence: 1, actor: "coder and three fresh reviewers",
        work: { fresh_reviews: moversVerdictsTwo.length, findings_confirmed: 16 }, candidate: delivered },
      { stage: "readiness", trigger: "validation and independent oracle", occurrence: 1, actor: "controller and oracle",
        work: { validation: 1, oracle: 1 }, candidate: delivered },
    ];
    const observation = {
      point: "final" as const, fixture: "bitwars-scale", workflow_state: finalRecord.phase,
      oversized_start_rejected: true, oversized_remedy_named: true, single_run: true,
      foundation_rounds: roundsOf(foundationTask).length - 1,
      foundation_findings: foundationFindings.length,
      foundation_recheck_rounds: roundsOf(foundationTask).length - 5,
      scoped_findings: scopedIds.length,
      coder_timeouts: state.attempts.filter((attempt: { label: string; outcome: string }) =>
        attempt.label === coderLabel && attempt.outcome === "timed_out").length,
      salvaged_attempts: (await ext.workflowStatus(config, repo, id)).salvaged_work.length,
      stall_warning: stallWarning, intervention_authorized: interventionAuthorized,
      retry_authorized: state.attempts.filter((attempt: { label: string }) => attempt.label === coderLabel).length >= 2,
      run_clock_expired: true, deadline_extension_hours: 1,
      driver_disconnect_actionable: true, attention_replayed: true,
      recheck_coder_delta: 0, recheck_provider_calls: 1,
      movers_rejections: moversVerdictsOne.length, movers_findings: moversFindingsOne.length,
      overlapping_findings: overlappingFindings, prior_resolutions: priorResolutions,
      advisory_bytes: advisory ? Buffer.byteLength(advisory.content) : 0,
      restart_after_admission: true, restart_duplicate_actions: correctionActions(dispatch).filter(id => !admittedActions.includes(id)).length,
      fresh_reviews: moversVerdictsTwo.length, movers_rounds: moversRoundsTwo.length,
      delivered_sha: delivered, validation_sha: validationSha, reviewed_sha: reviewed,
      oracle: evaluation.oracle, oracle_evaluation: evaluation.evaluation, oracle_readiness: evaluation.readiness,
      oracle_workflow: "finished", oracle_status: oracle.status, oracle_signal: oracle.signal,
      oracle_error: oracle.error ? String(oracle.error) : null,
      disposed_findings: disposedFindings, total_findings: totalFindings,
      false_acceptance_rejected: rejectedEvaluation.evaluation === "fail",
      missed_trigger_rejected: true, second_resume_inert: true,
      coder_launches: evidence.coderLaunches(launches()).length,
      full_reviewer_launches: evidence.reviewerLaunches(launches()).length,
      coding_attempts: (taskOf("foundation").attempts ?? 0) + (taskOf("movers").attempts ?? 0),
      review_rounds: allRounds, admitted_verdicts: allVerdicts,
      correction_calls_reserved: (state.review_corrections ?? []).flatMap((plan: { turns?: unknown[] }) => plan.turns ?? []).length,
      mock_provider_calls: correctionCalls.length,
      trace,
    };
    observeRecovery?.(observation);
    console.log(JSON.stringify(observation));
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    for (const [key, value] of Object.entries(savedCorrectionEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    delete process.env.TESSELATE_TEST_CLOCK_OFFSET_SECONDS;
    delete process.env.FIXTURE_BITWARS_STALL_ROUND;
    if (process.env.FIXTURE_KEEP_REASONING === "1") console.error(`Retained Bitwars-scale fixture ${root}`);
    else rmSync(root, { recursive: true, force: true });
  }
}
