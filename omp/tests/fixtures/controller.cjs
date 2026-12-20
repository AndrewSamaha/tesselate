"use strict";
// Generic crash controller. The fixture owns the scenario and expected
// observations; this script only injects one named fault, records the point
// that actually fired and exits with the fixture's crash status.
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { faultPoint, faultOccurrence, recordFaultTrigger } = require("./faults.cjs");

const ui = {
  input: async () => { throw Error("Unexpected input"); },
  select: async (_, choices) => choices.includes("main") ? "main" : choices[0],
  confirm: async () => true,
  notify: () => {},
};

function waitForValidationStart(stateDir) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    try {
      if (readFileSync(join(stateDir, "validation-events.jsonl"), "utf8").includes("start")) return;
    } catch {}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}

async function main() {
  const [optionsPath, mode] = process.argv.slice(2);
  if (!optionsPath || !["start", "resume"].includes(mode)) throw new Error("Usage: controller.cjs <options.json> <start|resume>");
  const { config, repo, spec, graph, scenario, extension } = JSON.parse(readFileSync(optionsPath, "utf8"));
  const ext = await import(extension);
  if (mode === "start") {
    const expected = faultPoint(scenario), occurrence = faultOccurrence(scenario);
    let seen = 0;
    ext.setFaultInjectorForTests(point => {
      if (point !== expected) return;
      if (++seen !== occurrence) return;
      if (point === "during-validation:validation") waitForValidationStart(config.state_dir);
      recordFaultTrigger(config.state_dir, scenario, point, seen);
      process.exit(93);
    });
    await ext.startFeature(config, repo, spec, ui, undefined, { graph });
    throw new Error(`Fault ${scenario} did not fire at ${expected}`);
  }
  const id = readdirSync(join(config.state_dir, "omp-runs")).find(ext.isRunId);
  if (!id) throw new Error("No recorded run exists to resume");
  await ext.resumeFeature(config, repo, ui, id);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
