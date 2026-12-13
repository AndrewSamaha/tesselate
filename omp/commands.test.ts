import assert from "node:assert/strict";
import { agentCommands, workerCommands } from "./tesselate.ts";

type Config = { harness?: "freehand" } & Record<string, unknown>;
const freehand = { harness: "freehand" } as unknown as Parameters<typeof agentCommands>[0];
const omp = { harness: "omp" } as unknown as Parameters<typeof agentCommands>[0];

// A coder in a Freehand task worktree may run service-free checks, but never
// shared services, and must report evidence instead of claiming a pass.
const coder = workerCommands(freehand, "coder");
assert.match(coder, /Read repository AGENTS\.md before coding/);
assert.match(coder, /run service-free checks/);
assert.match(coder, /Do not start the app, engine, Redis, or any shared service/);
assert.match(coder, /not acceptance/);
assert.match(coder, /Report any check you ran and its result/);
assert.doesNotMatch(coder, /Do not .{0,40}run tests/);

// Reviewers get the same service-free allowance, scoped to the approved command.
const reviewer = workerCommands(freehand, "reviewer");
assert.match(reviewer, /run the approved service-free validation command/);
assert.match(reviewer, /Never start an app, engine, Redis, or other shared service/);
assert.match(reviewer, /never edit files to make a check pass/);
assert.doesNotMatch(reviewer, /Do not .{0,40}run tests/);

// OMP coders have task checkouts and shell tools; read-only OMP roles do not.
assert.match(workerCommands(omp, "coder"), /edit files and commit in this isolated task worktree/);
assert.match(workerCommands(omp, "coder"), /run service-free checks/);
assert.doesNotMatch(workerCommands(omp, "coder"), /Do not edit files, invoke shell, run tests/);
assert.match(workerCommands(omp, "reviewer"), /Do not edit files, invoke shell, run tests/);
assert.match(agentCommands(omp), /Do not edit files, invoke shell, run tests/);

// The coder's report is passed to reviewers as a claim to verify.
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("./tesselate.ts", import.meta.url), "utf8");
assert.match(source, /lane\.coder_summary = coderReport/);
assert.match(source, /Coder-reported checks from this round \(claims to verify, not evidence\)/);

console.log("commands policy ok");

// The full validation wrapper preserves order and the first real failure.
const { runValidation, validationSteps } = await import("./validate.ts");
const seen: string[] = [];
assert.equal(await runValidation(async (command) => {seen.push(command.join(" "));return seen.length===3?17:0;}),17);
assert.deepEqual(seen,validationSteps.slice(0,3).map(command=>command.join(" ")));
await assert.rejects(runValidation(async()=>{throw new Error("spawn failure");}),/spawn failure/);
assert.equal(await runValidation(async()=>0),0);

const { runValidationStep } = await import("./validate.ts");
assert.equal(await runValidationStep([process.execPath,"-e","process.exit(23)"],0,process.cwd()),23);
assert.equal(await runValidationStep(["tesselate-fixture-no-such-executable"],0,process.cwd()),127);
assert.notEqual(await runValidationStep([process.execPath,"-e","process.kill(process.pid,'SIGTERM')"],0,process.cwd()),0);
const oldTmp=process.env.TMPDIR;
assert.equal(await runValidationStep([process.execPath,"-e","process.exit(process.env.TMPDIR==='/tmp'?0:4)"],1,process.cwd()),0);
assert.equal(process.env.TMPDIR,oldTmp);


// Stock execution must not grow a hidden custom-harness prerequisite.
assert.doesNotMatch(source, /TESSELATE_(ADAPTER|REASONING|LIVE_CONTROL)_PROTOCOL/);
assert.doesNotMatch(source, /reasoning-capability-blocked|startup-ack-blocked/);
assert.match(source, /This is a role instruction, not a harness sandbox/);
assert.match(source, /No live updates or message-reading tool are promised/);
assert.match(source, /Soft budget: aim for a verdict/);
assert.match(source, /Current acceptance and specification are unchanged/);
assert.match(source, /instruction_evidence:"prompt-bound \/ launch-observed \/ model-acknowledged; not runtime-certified"/);
const skill=readFileSync(new URL("../freehand/SKILL.md",import.meta.url),"utf8");
assert.match(skill,/Templates are optional starting points/);
assert.match(skill,/not received by the current worker/);
assert.match(skill,/never signal a bare PID/i);
console.log("stock harness and squad prompt policy ok");
