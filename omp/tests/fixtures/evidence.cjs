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

// Compare durable state by identity so a replacement with an unchanged count is
// still a replay problem. Incidental read timestamps and array position are not
// evidence that a second resume did work, so the projections below omit them.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function stableFields(label, before, after) {
  const changed = Object.keys(before).filter(field => canonical(before[field]) !== canonical(after[field]));
  if (!changed.length) return [];
  const describe = value => {
    const text = canonical(value);
    return text.length > 96 ? `${text.slice(0, 93)}...` : text;
  };
  return [`${label} changed on replay: ${changed.map(field =>
    `${field} ${describe(before[field])} -> ${describe(after[field])}`).join(", ")}`];
}

function stableCollection(label, beforeItems, afterItems, keyOf, project) {
  const problems = [];
  const before = new Map((beforeItems ?? []).map(item => [keyOf(item), item]));
  const after = new Map((afterItems ?? []).map(item => [keyOf(item), item]));
  for (const [key, item] of before) {
    const current = after.get(key);
    if (!current) {
      problems.push(`${label} ${key} disappeared on replay`);
      continue;
    }
    problems.push(...stableFields(`${label} ${key}`, project(item), project(current)));
  }
  for (const key of after.keys()) {
    if (!before.has(key)) problems.push(`${label} ${key} appeared on replay`);
  }
  return problems;
}

function taskState(task) {
  return {
    attempts: task.attempts ?? null,
    status: task.status ?? null,
    owner: task.owner ?? null,
    submitted_commits: task.submitted_commits ?? [],
    result: task.result ?? null,
  };
}

function attemptState(attempt) {
  return {
    label: attempt.label ?? null,
    role: attempt.role ?? null,
    task_id: attempt.task_id ?? null,
    outcome: attempt.outcome ?? null,
    launch_fenced: attempt.launch_fenced ?? false,
    receipt: attempt.receipt ?? null,
    retry_authorized: attempt.retry_authorized ?? null,
  };
}

function correctionState(plan) {
  return {
    task_id: plan.task_id ?? null,
    round_id: plan.round_id ?? null,
    reviewer: plan.reviewer ?? null,
    spec_revision: plan.spec_revision ?? null,
    scope_hash: plan.scope_hash ?? null,
    response_hash: plan.response_hash ?? null,
    budget: plan.budget ?? null,
    blocked: plan.blocked ?? null,
    retry: plan.retry ? {
      cause: plan.retry.cause ?? null,
      ordinal: plan.retry.ordinal ?? null,
      output_tokens: plan.retry.output_tokens ?? null,
      prior_deadline: plan.retry.prior_deadline ?? null,
      prior_receipt_hash: plan.retry.prior_receipt_hash ?? null,
      reason: plan.retry.reason ?? null,
      requested_by: plan.retry.requested_by ?? null,
    } : null,
    turns: (plan.turns ?? []).map(turn => ({
      ordinal: turn.ordinal ?? null,
      request_hash: turn.request_hash ?? null,
      receipt_hash: turn.receipt_hash ?? null,
      result: turn.result ?? null,
      usage: turn.usage ?? null,
      provider: turn.provider ?? null,
    })),
  };
}

function actionState(action) {
  return {
    applied_event: action.applied_event ?? null,
    checkpoint_id: action.checkpoint_id ?? null,
    spec_revision: action.spec_revision ?? null,
    task_id: action.task_id ?? null,
    task_revision: action.task_revision ?? null,
    candidate: action.candidate ?? null,
    decision: action.decision ?? null,
  };
}

function deliveryState(delivery) {
  return {
    stock: delivery.stock ?? false,
    task_id: delivery.task_id ?? null,
    actor: delivery.actor ?? null,
    spec_revision: delivery.spec_revision ?? null,
    candidate: delivery.candidate ?? null,
    role: delivery.role ?? null,
    instruction_ids: delivery.instruction_ids ?? [],
    manifest_hash: delivery.manifest_hash ?? null,
    acknowledged: delivery.acknowledged ?? false,
    blocked: delivery.blocked ?? false,
    action_id: delivery.action_id ?? "",
    startup_acknowledged: delivery.startup_acknowledged ?? false,
    prompt: delivery.prompt ? {
      hash: delivery.prompt.hash ?? null,
      launch_log_hash: delivery.prompt.launch_log_hash ?? null,
    } : null,
  };
}

function instructionState(instruction) {
  return {
    task_id: instruction.task_id ?? null,
    attempt_id: instruction.attempt_id ?? null,
    spec_revision: instruction.spec_revision ?? null,
    kind: instruction.kind ?? null,
    hash: instruction.hash ?? null,
    acknowledged: instruction.acknowledged ?? false,
  };
}

function grantState(grant) {
  return {
    scope: grant.scope ?? null,
    one_shot: grant.one_shot ?? false,
    consumed: Boolean(grant.consumed_at),
    revoked: Boolean(grant.revoked_at),
    expires_at: grant.expires_at ?? null,
    human_source: grant.human_source ?? null,
    reason: grant.reason ?? null,
  };
}

function replayProblems(before, after) {
  const problems = [];
  for (const key of ["launches", "verdicts", "rounds"]) {
    if (canonical(before[key] ?? []) !== canonical(after[key] ?? [])) problems.push(`${key} changed on replay`);
  }
  const prior = before.ledger ?? {};
  const current = after.ledger ?? {};
  problems.push(...stableFields("task", taskState(before.task ?? {}), taskState(after.task ?? {})));
  problems.push(...stableCollection("attempt", prior.attempts, current.attempts, attempt => attempt.id, attemptState));
  problems.push(...stableCollection("review correction", prior.review_corrections, current.review_corrections,
    plan => plan.attempt_id, correctionState));
  problems.push(...stableCollection("action", prior.actions, current.actions, action => action.id, actionState));
  problems.push(...stableCollection("delivery", prior.deliveries, current.deliveries,
    delivery => delivery.attempt_id, deliveryState));
  problems.push(...stableCollection("instruction", prior.instructions, current.instructions,
    instruction => instruction.id, instructionState));
  problems.push(...stableCollection("authorization grant", prior.authorization_grants, current.authorization_grants,
    grant => grant.id, grantState));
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
