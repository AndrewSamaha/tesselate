"use strict";
// Named fault scenarios shared by the crash fixtures, the controller that
// injects them and the runner that verifies the recorded trigger.
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const triggerFile = "fixture-fault-trigger.json";
// A scenario names one injection point and, when a workflow reaches the same
// point repeatedly, which occurrence is the crash. Several scenarios may share
// a point; the recorded scenario keeps them distinct.
const faultScenarios = Object.freeze({
  "crash-review": { point: "after-review-submission" },
  "crash-disposition": { point: "after-finding-disposition" },
  "crash-correction-dispatch": { point: "after-finding-disposition" },
  "cross-round": { point: "after-finding-disposition", occurrence: 2 },
  "two-corrections": { point: "after-finding-disposition", occurrence: 2 },
  "shared-regression-crash": { point: "before-regression-evidence" },
  "shared-regression-legacy": { point: "before-regression-evidence" },
  "driver-repair": { point: "before-regression-evidence" },
  "crash-brief-pin": { point: "after-correction-brief-pin" },
  "crash-validation-reservation": { point: "after-validation-reservation:validation" },
  "crash-validation-live": { point: "during-validation:validation" },
  "crash-terminal-failure": { point: "after-terminal-projection:reviewer" },
  "crash-reservation-commit": { point: "after-reservation-commit:coder" },
  "crash-launch-commit": { point: "after-attempt-launch-commit:coder" },
  "crash-terminal-projection": { point: "after-terminal-projection:coder" },
  "crash-ack": { point: "after-terminal-receipt:coder" },
  "crash-final-ack": { point: "after-acknowledgment:coder" },
  "crash-reserve": { point: "after-attempt-reservation:coder" },
  "crash-validation": { point: "after-validation-evidence" },
  "crash-complete": { point: "after-run-completion" },
  "global-stop": { point: "after-attempt-reservation:coder" },
  "bitwars-scale-restart": { point: "after-decision-apply" },
  "stock-unknown": { point: "after-terminal-receipt:coder" },
});
const faultPoints = Object.freeze(Object.fromEntries(
  Object.entries(faultScenarios).map(([scenario, fault]) => [scenario, fault.point])));

function faultScenario(scenario) {
  if (typeof scenario !== "string" || !scenario) throw new Error("A named fault scenario is required");
  const fault = faultScenarios[scenario];
  if (!fault) throw new Error(`Unknown fault scenario: ${scenario}`);
  return { point: fault.point, occurrence: fault.occurrence ?? 1 };
}

function faultPoint(scenario) {
  return faultScenario(scenario).point;
}

function faultOccurrence(scenario) {
  return faultScenario(scenario).occurrence;
}

function triggerPath(stateDir) {
  return join(stateDir, triggerFile);
}

function recordFaultTrigger(stateDir, scenario, point, occurrence = faultOccurrence(scenario)) {
  const { point: expected, occurrence: expectedOccurrence } = faultScenario(scenario);
  if (point !== expected) throw new Error(`Fault ${scenario} fired at ${point}, expected ${expected}`);
  if (occurrence !== expectedOccurrence) {
    throw new Error(`Fault ${scenario} fired on occurrence ${occurrence}, expected ${expectedOccurrence}`);
  }
  const record = { scenario, point, occurrence, pid: process.pid, at: new Date().toISOString() };
  // wx keeps a second injection in the same run from silently overwriting evidence.
  writeFileSync(triggerPath(stateDir), JSON.stringify(record) + "\n", { flag: "wx" });
  return record;
}

function readFaultTrigger(stateDir) {
  try {
    return JSON.parse(readFileSync(triggerPath(stateDir), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    if (error instanceof SyntaxError) throw new Error(`Malformed fault trigger evidence: ${error.message}`);
    throw error;
  }
}

function verifyFaultTrigger(stateDir, scenario) {
  const { point: expected, occurrence: expectedOccurrence } = faultScenario(scenario);
  const trigger = readFaultTrigger(stateDir);
  if (!trigger) throw new Error(`Fault ${scenario} did not fire at ${expected}: no trigger was recorded`);
  if (trigger.scenario !== scenario) throw new Error(`Fault trigger names scenario ${trigger.scenario}, expected ${scenario}`);
  if (trigger.point !== expected) throw new Error(`Fault ${scenario} fired at ${trigger.point}, expected ${expected}`);
  if (trigger.occurrence !== expectedOccurrence) {
    throw new Error(`Fault ${scenario} fired on occurrence ${trigger.occurrence}, expected ${expectedOccurrence}`);
  }
  return trigger;
}

module.exports = {
  faultScenarios, faultPoints, faultScenario, faultPoint, faultOccurrence,
  triggerPath, recordFaultTrigger, readFaultTrigger, verifyFaultTrigger,
};
