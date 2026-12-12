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

// The OMP harness has no isolated checkout to execute in; keep the old restriction.
for (const role of ["coder", "reviewer"] as const) {
  assert.match(workerCommands(omp, role), /Do not edit files, invoke shell, run tests/);
}

// The coder's report is passed to reviewers as a claim to verify.
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("./tesselate.ts", import.meta.url), "utf8");
assert.match(source, /lane\.coder_summary = coderReport/);
assert.match(source, /Coder-reported checks from this round \(claims to verify, not evidence\)/);

console.log("commands policy ok");
