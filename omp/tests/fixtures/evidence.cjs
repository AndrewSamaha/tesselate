"use strict";
// Durable readers and checks for persisted coordinator evidence. Keep scenario
// expectations in the scenario; these helpers only describe and compare what
// the ledger, review tables and launch log actually recorded.
const { readFileSync } = require("node:fs");
const { basename, join } = require("node:path");

const PAGE = Object.freeze({ limit: 500, after: null });

function readLaunches(stateDir, file = "worker-launches.jsonl") {
  let text;
  try {
    text = readFileSync(join(stateDir, file), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return text.split("\n").filter(Boolean).map((line, index) => {
    let launch;
    try {
      launch = JSON.parse(line);
    } catch {
      throw new Error(`Malformed ${file} line ${index + 1}: ${line.slice(0, 120)}`);
    }
    if (!launch || typeof launch.role !== "string") throw new Error(`${file} line ${index + 1} lacks a worker role`);
    return launch;
  });
}

function pageItems(call, op, params) {
  const result = call(op, { ...params, page: PAGE });
  if (result.items.length >= PAGE.limit) throw new Error(`Persisted evidence requires an untruncated ${op} page`);
  return result.items;
}

function readReviewEvidence(stateDir, call, runId, taskId) {
  const task = pageItems(call, "tasks.list", { run_id: runId }).find(item => item.id === taskId);
  if (!task) throw new Error(`Persisted review evidence requires task ${taskId}`);
  const rounds = pageItems(call, "reviews.rounds.list", { task_id: taskId });
  const verdicts = pageItems(call, "reviews.list", { task_id: taskId });
  return { task, rounds, verdicts, launches: readLaunches(stateDir), ledger: call("supervision.snapshot", { run_id: runId }) };
}

function duplicateVerdicts(rounds, verdicts) {
  const duplicates = [];
  for (const round of rounds) {
    const counts = new Map();
    for (const verdict of verdicts.filter(item => item.round_id === round.id)) {
      counts.set(verdict.reviewer, (counts.get(verdict.reviewer) ?? 0) + 1);
    }
    for (const [reviewer, count] of counts) {
      if (count > 1) duplicates.push({ round_id: round.id, reviewer, count });
    }
  }
  return duplicates;
}

// A launch's session directory is named from the coordinator's durable worker
// label; it is not derived from user-facing prompt prose.
function launchKey(launch) {
  if (typeof launch.session !== "string" || !launch.session) throw new Error(`Launch ${launch.role} lacks its session identity`);
  const name = basename(launch.session);
  if (!name.startsWith("session-") || name.length === "session-".length) throw new Error(`Launch session ${launch.session} does not name a worker`);
  return name.slice("session-".length);
}

function reviewerLaunches(launches) {
  return launches.filter(launch => launch.role === "reviewer");
}

function coderLaunches(launches) {
  return launches.filter(launch => launch.role === "coder");
}

function reviewRecoveryProblems(evidence, { rounds: expectedRounds, reviewersPerRound = 2, reviewerLaunches: expectedReviewerLaunches = expectedRounds * reviewersPerRound, coderLaunches: expectedCoderLaunches } = {}) {
  const problems = [];
  const { task, rounds, verdicts, launches, ledger } = evidence;
  if (rounds.length !== expectedRounds) problems.push(`expected ${expectedRounds} review rounds, found ${rounds.length}`);
  if (new Set(rounds.map(round => round.id)).size !== rounds.length) problems.push("review round IDs are not unique");
  if (new Set(verdicts.map(verdict => verdict.id)).size !== verdicts.length) problems.push("review verdict IDs are not unique");
  for (const duplicate of duplicateVerdicts(rounds, verdicts)) {
    problems.push(`duplicate vote in round ${duplicate.round_id} by ${duplicate.reviewer} (${duplicate.count})`);
  }
  for (const round of rounds) {
    const roundVerdicts = verdicts.filter(verdict => verdict.round_id === round.id);
    if (roundVerdicts.length !== reviewersPerRound) problems.push(`round ${round.id} has ${roundVerdicts.length} verdicts, expected ${reviewersPerRound}`);
    const reviewers = new Set(roundVerdicts.map(verdict => verdict.reviewer));
    if (reviewers.size !== reviewersPerRound) problems.push(`round ${round.id} has ${reviewers.size} independent reviewers, expected ${reviewersPerRound}`);
    if (roundVerdicts.some(verdict => verdict.reviewer === task.owner)) problems.push(`round ${round.id} includes the coder as reviewer`);
  }
  const launchesForReview = reviewerLaunches(launches);
  const keys = [];
  for (const launch of launchesForReview) {
    try {
      keys.push(launchKey(launch));
    } catch (error) {
      problems.push(error.message);
    }
  }
  if (launchesForReview.length !== expectedReviewerLaunches) problems.push(`expected ${expectedReviewerLaunches} reviewer launches, found ${launchesForReview.length}`);
  if (new Set(keys).size !== keys.length) problems.push(`duplicate reviewer launches: ${keys.join(", ")}`);
  const succeeded = (ledger.attempts ?? []).filter(attempt => attempt.role === "reviewer" && attempt.outcome === "succeeded");
  if (succeeded.length !== expectedReviewerLaunches) problems.push(`expected ${expectedReviewerLaunches} successful reviewer attempts, found ${succeeded.length}`);
  if (new Set(succeeded.map(attempt => attempt.label)).size !== succeeded.length) problems.push("successful reviewer attempt labels are not unique");
  const labels = succeeded.map(attempt => attempt.label);
  for (const key of keys) {
    if (!labels.some(label => label === key || label.endsWith(`-${key}`))) problems.push(`reviewer launch ${key} has no successful ledger attempt`);
  }
  for (const label of labels) {
    if (!keys.some(key => label === key || label.endsWith(`-${key}`))) problems.push(`successful reviewer attempt ${label} has no recorded launch`);
  }
  if (expectedCoderLaunches !== undefined) {
    const coders = coderLaunches(launches);
    if (coders.length !== expectedCoderLaunches) problems.push(`expected ${expectedCoderLaunches} coder launches, found ${coders.length}`);
    const succeededCoders = (ledger.attempts ?? []).filter(attempt => attempt.role === "coder" && attempt.outcome === "succeeded");
    if (succeededCoders.length !== expectedCoderLaunches) problems.push(`expected ${expectedCoderLaunches} successful coder attempts, found ${succeededCoders.length}`);
  }
  return problems;
}

function replayProblems(before, after) {
  const problems = [];
  for (const key of ["launches", "verdicts", "rounds"]) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) problems.push(`${key} changed on replay`);
  }
  return problems;
}

module.exports = {
  PAGE,
  readLaunches,
  pageItems,
  readReviewEvidence,
  duplicateVerdicts,
  launchKey,
  reviewerLaunches,
  coderLaunches,
  reviewRecoveryProblems,
  replayProblems,
};
