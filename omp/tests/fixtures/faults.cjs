"use strict";
// Named fault scenarios shared by the crash fixtures, the controller that
// injects them and the runner that verifies the recorded trigger.
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const triggerFile = "fixture-fault-trigger.json";
const faultPoints = Object.freeze({
  "crash-review": "after-review-submission",
  "crash-disposition": "after-finding-disposition",
  "crash-correction-dispatch": "after-finding-disposition",
  "crash-brief-pin": "after-correction-brief-pin",
  "crash-validation-reservation": "after-validation-reservation:validation",
  "crash-validation-live": "during-validation:validation",
  "crash-terminal-failure": "after-terminal-projection:reviewer",
  "crash-reservation-commit": "after-reservation-commit:coder",
  "crash-launch-commit": "after-attempt-launch-commit:coder",
  "crash-terminal-projection": "after-terminal-projection:coder",
  "crash-ack": "after-terminal-receipt:coder",
  "crash-final-ack": "after-acknowledgment:coder",
  "crash-reserve": "after-attempt-reservation:coder",
  "crash-validation": "after-validation-evidence",
  "crash-complete": "after-run-completion",
  "global-stop": "after-attempt-reservation:coder",
  "stock-unknown": "after-terminal-receipt:coder",
});

function faultPoint(scenario) {
  if (typeof scenario !== "string" || !scenario) throw new Error("A named fault scenario is required");
  const point = faultPoints[scenario];
  if (!point) throw new Error(`Unknown fault scenario: ${scenario}`);
  return point;
}

function triggerPath(stateDir) {
  return join(stateDir, triggerFile);
}

function recordFaultTrigger(stateDir, scenario, point) {
  const expected = faultPoint(scenario);
  if (point !== expected) throw new Error(`Fault ${scenario} fired at ${point}, expected ${expected}`);
  const record = { scenario, point, pid: process.pid, at: new Date().toISOString() };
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
  const expected = faultPoint(scenario);
  const trigger = readFaultTrigger(stateDir);
  if (!trigger) throw new Error(`Fault ${scenario} did not fire at ${expected}: no trigger was recorded`);
  if (trigger.scenario !== scenario) throw new Error(`Fault trigger names scenario ${trigger.scenario}, expected ${scenario}`);
  if (trigger.point !== expected) throw new Error(`Fault ${scenario} fired at ${trigger.point}, expected ${expected}`);
  return trigger;
}

module.exports = { faultPoints, faultPoint, triggerPath, recordFaultTrigger, readFaultTrigger, verifyFaultTrigger };
