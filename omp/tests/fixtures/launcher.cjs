#!/usr/bin/env node
"use strict";
// Scripted Freehand launcher shared by the reasoning fixtures. It installs as
// `bin/freehand` and delegates to the scripted worker in the same directory.
// The mode is fixture infrastructure, not an expected coordinator outcome.
const fs = require("node:fs"), cp = require("node:child_process"), path = require("node:path");

const mode = process.env.FIXTURE_LAUNCHER_MODE ?? "result";
if (process.argv.includes("--help") || mode === "stock") {
  console.log(mode === "detached" ? "Fixture stock Freehand: --json -p" : "fixture stock Freehand --help");
  process.exit(0);
}
if (!["result", "detached"].includes(mode)) throw new Error(`Unknown launcher mode: ${mode}`);
// A correction provider environment must never reach a worker process.
if (Object.keys(process.env).some(key => key.startsWith("TESSELATE_CORRECTION_"))) process.exit(93);

const prompt = fs.readFileSync(0, "utf8");
const result = cp.spawnSync(process.execPath, [path.join(__dirname, "omp"), "--cwd", process.cwd(),
  "--session-dir", process.cwd(), prompt], { encoding: "utf8", env: process.env });
if (result.status !== 0) {
  process.stderr.write(result.stderr || result.stdout);
  process.exit(result.status || 1);
}
const ack = prompt.match(/TESSELATE_ACK ([0-9a-f]{64})/);
const line = ack ? "TESSELATE_ACK " + ack[1] + "\n" : "";
// Detached start keeps the receipt line in the summary; the correction
// provider path re-adds it after stripping so the receipt stays first.
const summary = mode === "detached"
  ? result.stdout.replace(/^Working\.\.\.\n/gm, "")
  : line + result.stdout
    .replace(/^TESSELATE_ACK [0-9a-f]{64}\r?\n/gm, "")
    .replace(/^Working\.\.\.\n/gm, "");
process.stdout.write(JSON.stringify({
  type: "result",
  status: "done",
  summary,
  ...(mode === "detached" ? {} : { model: "fixture-review-model" }),
}) + "\n");
