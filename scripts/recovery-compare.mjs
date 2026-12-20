// Pure paired-report shaping and validation for scripts/compare-recovery.mjs.
// Keep this module free of process spawning so comparisons can be validated
// without building the Rust binary or running a fixture.

import { validateCaseRecord } from './recovery-report.mjs';

export const COMPARISON_SCHEMA_VERSION = 1;
export const COMPARISON_STATUSES = Object.freeze(['parity', 'expected-change', 'regression', 'invalid']);

const FATAL = 'fatal';
const WARNING = 'warning';
const REGRESSION_CODES = new Set([
  'unexpected-result',
  'unexpected-outcome-change',
  'validation-regression',
  'readiness-regression',
  'correctness-regression',
]);

const WORK_METRICS = Object.freeze([
  ['coder_launches', record => record.counters?.coder_launches],
  ['reviewer_launches', record => record.counters?.reviewer_launches],
  ['task_attempts', record => record.counters?.task_attempts],
  ['review_rounds', record => record.counters?.review_rounds],
  ['admitted_verdicts', record => record.counters?.admitted_verdicts],
  ['correction_reservations', record => record.counters?.correction_reservations],
  ['mock_provider_calls', record => record.counters?.mock_provider_calls],
  ['scripted_retry_authorizations', record => record.evidence?.admission?.scripted_retry_authorizations],
  ['correction_actions', record => record.evidence?.admission?.correction_actions],
  ['provider_calls_after_restarts', record => record.evidence?.recovery?.provider_calls_after_restarts],
  ['receipt_replay_coder_launches', record => record.receipt_replay_delta?.coder_launches],
  ['receipt_replay_reviewer_launches', record => record.receipt_replay_delta?.full_reviewer_launches],
  ['receipt_replay_review_rounds', record => record.receipt_replay_delta?.review_rounds],
  ['receipt_replay_admitted_verdicts', record => record.receipt_replay_delta?.admitted_verdicts],
  ['receipt_replay_mock_provider_calls', record => record.receipt_replay_delta?.mock_provider_calls],
  ['second_resume_coder_launches', record => record.second_resume_delta?.coder_launches],
  ['second_resume_reviewer_launches', record => record.second_resume_delta?.reviewer_launches],
  ['second_resume_review_rounds', record => record.second_resume_delta?.review_rounds],
  ['second_resume_admitted_verdicts', record => record.second_resume_delta?.admitted_verdicts],
  ['second_resume_mock_provider_calls', record => record.second_resume_delta?.mock_provider_calls],
]);

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (value, key) => value !== null && typeof value === 'object' && Object.hasOwn(value, key);
const caseLabel = record => typeof record?.case === 'string' && /^[\w.-]{1,100}$/.test(record.case)
  ? ` (case ${record.case})`
  : '';

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const sameJson = (left, right) => canonical(left) === canonical(right);
const numberOrNull = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const outcomeMatches = (observed, expected) => Array.isArray(expected)
  ? expected.includes(observed)
  : observed === expected;

function metric(baseline, candidate) {
  const from = numberOrNull(baseline);
  const to = numberOrNull(candidate);
  const comparable = from !== null && to !== null;
  const unknownSide = from === null && to === null ? null : from === null ? 'baseline' : to === null ? 'candidate' : null;
  return {
    baseline: from,
    candidate: to,
    delta: comparable ? to - from : null,
    comparable,
    unknown_side: unknownSide,
  };
}

function sideSnapshot(record) {
  if (!record) return null;
  const validation = record.evidence?.validation ?? {};
  const readiness = record.evidence?.readiness ?? {};
  const correctness = record.evidence?.correctness ?? {};
  return {
    expected_outcome: record.expected_outcome ?? null,
    observed_outcome: record.observed_outcome ?? null,
    passed: record.passed,
    failure_kind: record.failure?.kind ?? null,
    observation_status: record.observation_status,
    validation: {
      passed: validation.validation_passed ?? null,
      outcome: validation.validation_outcome ?? null,
    },
    readiness: {
      applied: readiness.ready_checkpoint ?? null,
    },
    correctness: {
      oracle: correctness.oracle ?? null,
      evaluation: correctness.oracle_evaluation ?? null,
      readiness: correctness.oracle_readiness ?? null,
      status: correctness.oracle_status ?? null,
      signal: correctness.oracle_signal ?? null,
      error: correctness.oracle_error ?? null,
    },
  };
}

function correctnessGrade(correctness) {
  if (!correctness) return null;
  if (correctness.evaluation === 'pass' || correctness.evaluation === 'correctly-blocked') return 2;
  if (correctness.evaluation === 'fail' || correctness.oracle === 'incorrect') return 0;
  return null;
}

function compareOutcome(base, cand) {
  const baseline = base ? {
    expected: base.expected_outcome,
    observed: base.observed_outcome,
    passed: base.passed,
  } : null;
  const candidate = cand ? {
    expected: cand.expected_outcome,
    observed: cand.observed_outcome,
    passed: cand.passed,
  } : null;
  const changed = Boolean(base && cand && base.observed_outcome !== cand.observed_outcome);
  const declaredChange = Boolean(base && cand && !sameJson(base.expected_outcome, cand.expected_outcome));
  const expectedChange = Boolean(changed && declaredChange && base.passed && cand.passed);
  const unexpected = [];
  if (base && !base.passed) unexpected.push('baseline did not meet its expected result');
  if (cand && !cand.passed) unexpected.push('candidate did not meet its expected result');
  if (base && !outcomeMatches(base.observed_outcome, base.expected_outcome)) {
    unexpected.push('baseline observed outcome differs from its expectation');
  }
  if (cand && !outcomeMatches(cand.observed_outcome, cand.expected_outcome)) {
    unexpected.push('candidate observed outcome differs from its expectation');
  }
  if (changed && !declaredChange) unexpected.push('outcome changed without different declared expectations');
  return { baseline, candidate, changed, declared_change: declaredChange, expected_change: expectedChange, unexpected };
}

function compareCategory(base, cand, state) {
  const baseline = base ? state(base) : null;
  const candidate = cand ? state(cand) : null;
  return {
    baseline,
    candidate,
    changed: Boolean(baseline && candidate && !sameJson(baseline, candidate)),
  };
}

function compareValidation(base, cand) {
  const result = compareCategory(base, cand, side => sideSnapshot(side).validation);
  result.regression = Boolean(result.baseline?.passed === true && result.candidate?.passed !== true);
  result.improvement = Boolean(result.baseline?.passed !== true && result.candidate?.passed === true);
  return result;
}

function compareReadiness(base, cand) {
  const result = compareCategory(base, cand, side => sideSnapshot(side).readiness);
  result.regression = Boolean(result.baseline?.applied === true && result.candidate?.applied !== true);
  result.improvement = Boolean(result.baseline?.applied !== true && result.candidate?.applied === true);
  return result;
}

function compareCorrectness(base, cand) {
  const result = compareCategory(base, cand, side => sideSnapshot(side).correctness);
  const baseGrade = correctnessGrade(result.baseline);
  const candGrade = correctnessGrade(result.candidate);
  result.grade = { baseline: baseGrade, candidate: candGrade };
  result.regression = Boolean(
    (baseGrade !== null && candGrade === null)
    || (baseGrade !== null && candGrade !== null && candGrade < baseGrade),
  );
  result.improvement = Boolean(
    (baseGrade === null && candGrade !== null)
    || (baseGrade !== null && candGrade !== null && candGrade > baseGrade),
  );
  result.findings = [];
  for (const [label, snapshot] of [['baseline', result.baseline], ['candidate', result.candidate]]) {
    if (snapshot && snapshot.readiness === true
      && (snapshot.evaluation === 'fail' || snapshot.oracle === 'incorrect')) {
      result.findings.push({
        code: 'false-readiness',
        side: label,
        detail: `${label} applied readiness to a candidate its independent oracle judged incorrect`,
      });
    }
  }
  return result;
}

// One paired trial's counter readings. A null on either side is unknown, never
// zero; both sides null is inapplicable and participates in no claim.
function workReadings(base, cand) {
  const metrics = Object.fromEntries(WORK_METRICS.map(([name, read]) => [name, metric(
    base ? read(base) : null,
    cand ? read(cand) : null,
  )]));
  const entries = Object.entries(metrics);
  return {
    metrics,
    reduced: entries.filter(([, entry]) => entry.comparable && entry.delta < 0).map(([name]) => name),
    increased: entries.filter(([, entry]) => entry.comparable && entry.delta > 0).map(([name]) => name),
    unknown: entries.filter(([, entry]) => entry.unknown_side !== null).map(([name]) => name),
    inapplicable: entries.filter(([, entry]) => !entry.comparable && entry.unknown_side === null).map(([name]) => name),
  };
}

// Totals describe the paired sample; the per-trial entries keep every delta.
// Counters add across trials, so a total is meaningful only when every trial
// has a known value for that side. Sign consistency is decided per trial, not
// from the total, so reordering complete pairs cannot change the verdict.
function aggregateMetric(perTrial) {
  const sum = values => values.length && values.every(value => value !== null)
    ? values.reduce((total, value) => total + value, 0)
    : null;
  const baseline = sum(perTrial.map(entry => entry.baseline));
  const candidate = sum(perTrial.map(entry => entry.candidate));
  const sides = new Set(perTrial.map(entry => entry.unknown_side).filter(side => side !== null));
  return {
    baseline,
    candidate,
    delta: baseline !== null && candidate !== null ? candidate - baseline : null,
    comparable: perTrial.length > 0 && perTrial.every(entry => entry.comparable),
    unknown_side: sides.size === 0 ? null : sides.size === 1 ? [...sides][0] : 'both',
  };
}

// Compare corresponding baseline/candidate trials in index order. A savings
// claim needs a reduction of the same counter in every paired trial, no
// increase in any trial, and known values everywhere; anything less stays a
// descriptive difference with the blocking evidence named.
function compareWork(baselineTrials, candidateTrials) {
  const pairs = Math.min(baselineTrials.length, candidateTrials.length);
  const trials = [];
  for (let index = 0; index < pairs; index++) {
    const readings = workReadings(baselineTrials[index], candidateTrials[index]);
    trials.push({
      trial: index + 1,
      metrics: readings.metrics,
      reduced: readings.reduced,
      increased: readings.increased,
      unknown: readings.unknown,
      inapplicable: readings.inapplicable,
    });
  }
  const metrics = {};
  const reduced = [];
  const increased = [];
  const unknown = [];
  const inapplicable = [];
  const varied = [];
  const contradictory = [];
  for (const [name] of WORK_METRICS) {
    const perTrial = trials.map(trial => trial.metrics[name]);
    metrics[name] = aggregateMetric(perTrial);
    if (perTrial.some(entry => entry.unknown_side !== null)) unknown.push(name);
    const allInapplicable = perTrial.length > 0
      && perTrial.every(entry => !entry.comparable && entry.unknown_side === null);
    if (allInapplicable) inapplicable.push(name);
    const deltas = perTrial.filter(entry => entry.comparable).map(entry => entry.delta);
    const observedDeltas = perTrial.map(entry => entry.comparable ? entry.delta : null);
    const allReduced = perTrial.length > 0 && deltas.length === perTrial.length && deltas.every(delta => delta < 0);
    const someReduced = deltas.some(delta => delta < 0);
    if (allReduced) reduced.push(name);
    if (deltas.some(delta => delta > 0)) increased.push(name);
    if (new Set(observedDeltas).size > 1) varied.push(name);
    const changedCoverage = deltas.length > 0 && deltas.length < perTrial.length && !allInapplicable;
    if ((someReduced && !allReduced) || changedCoverage) contradictory.push(name);
  }
  const equalCounts = baselineTrials.length === candidateTrials.length;
  const everyTrialValid = pairs > 0 && equalCounts && trials.every((_, index) => {
    const base = baselineTrials[index];
    const cand = candidateTrials[index];
    return base.passed && cand.passed
      && base.observation_status === 'final' && cand.observation_status === 'final';
  });
  const pairOutcomes = trials.map((_, index) => [
    baselineTrials[index].observed_outcome,
    candidateTrials[index].observed_outcome,
  ]);
  const sameOutcome = pairs > 0
    && pairOutcomes.every(([base, cand]) => base !== null && base === cand)
    && pairOutcomes.every(([base]) => base === pairOutcomes[0][0]);
  const eligible = Boolean(everyTrialValid && sameOutcome);
  let reason = null;
  if (!baselineTrials.length || !candidateTrials.length) {
    reason = 'missing side';
  } else if (!equalCounts) {
    reason = `missing paired trial evidence (${baselineTrials.length} vs ${candidateTrials.length})`;
  } else if (trials.some((_, index) => !baselineTrials[index].passed || !candidateTrials[index].passed)) {
    reason = 'a side failed';
  } else if (trials.some((_, index) => baselineTrials[index].observation_status !== 'final'
    || candidateTrials[index].observation_status !== 'final')) {
    reason = 'missing final evidence';
  } else if (!sameOutcome) {
    reason = 'observed outcome changed';
  } else if (unknown.length) {
    reason = `unknown work counts: ${unknown.join(', ')}`;
  } else if (contradictory.length) {
    reason = `inconsistent work evidence: ${contradictory.join(', ')}`;
  } else if (increased.length) {
    reason = `work increased: ${increased.join(', ')}`;
  } else if (!reduced.length) {
    reason = 'no work difference';
  }
  const claimed = Boolean(eligible && unknown.length === 0 && contradictory.length === 0
    && reduced.length > 0 && increased.length === 0);
  return {
    metrics,
    trials,
    pairs,
    reduced,
    increased,
    unknown,
    inapplicable,
    varied,
    contradictory,
    same_outcome: sameOutcome,
    savings: { eligible, claimed, reason: claimed ? `work reduced: ${reduced.join(', ')}` : reason },
  };
}

function compareSides(baselineTrials, candidateTrials) {
  const base = baselineTrials[0] ?? null;
  const cand = candidateTrials[0] ?? null;
  const outcome = compareOutcome(base, cand);
  const validation = compareValidation(base, cand);
  const readiness = compareReadiness(base, cand);
  const correctness = compareCorrectness(base, cand);
  const work = compareWork(baselineTrials, candidateTrials);
  const problems = [];
  const warnings = [];

  if (outcome.changed && !outcome.declared_change) {
    problems.push({
      code: 'unexpected-outcome-change',
      severity: FATAL,
      side: 'comparison',
      detail: `${fmt(outcome.baseline?.observed)} -> ${fmt(outcome.candidate?.observed)} without different per-side expectations`,
    });
  }
  if (validation.regression) {
    problems.push({
      code: 'validation-regression',
      severity: FATAL,
      side: 'candidate',
      detail: `validation ${fmt(validation.baseline?.passed)} -> ${fmt(validation.candidate?.passed)}`,
    });
  }
  if (readiness.regression) {
    problems.push({
      code: 'readiness-regression',
      severity: FATAL,
      side: 'candidate',
      detail: `readiness ${fmt(readiness.baseline?.applied)} -> ${fmt(readiness.candidate?.applied)}`,
    });
  }
  if (correctness.regression) {
    problems.push({
      code: 'correctness-regression',
      severity: FATAL,
      side: 'candidate',
      detail: `oracle ${fmt(correctness.baseline?.evaluation)} -> ${fmt(correctness.candidate?.evaluation)}`,
    });
  }
  if (work.savings.eligible && work.increased.length) {
    warnings.push({
      code: 'work-increase',
      severity: WARNING,
      side: 'candidate',
      detail: `candidate used more work for the same outcome: ${work.increased.join(', ')}`,
    });
  }
  return { outcome, validation, readiness, correctness, work, problems, warnings };
}

// The pair verdict is authoritative: a non-parity pair cannot be eligible for
// or claim savings, whatever the individual side records and counters say.
function applyPairVerdict(comparison, status, fatal) {
  if (status === 'parity') return;
  const savings = comparison.work.savings;
  savings.eligible = false;
  savings.claimed = false;
  if (status === 'expected-change') return;
  const codes = [...new Set(fatal
    .filter(problem => status === 'regression' ? REGRESSION_CODES.has(problem.code) : !REGRESSION_CODES.has(problem.code))
    .map(problem => problem.code))].sort();
  savings.reason = `${status === 'regression' ? 'pair regressed' : 'pair is invalid'}: ${codes.join(', ') || 'unspecified'}`;
}

function stabilityKey(record) {
  const e = record.evidence ?? {};
  const validation = e.validation ?? {};
  const readiness = e.readiness ?? {};
  const correctness = e.correctness ?? {};
  const review = e.review ?? {};
  const recovery = e.recovery ?? {};
  const compile = e.compile ?? {};
  const admission = e.admission ?? {};
  return {
    outcome: record.observed_outcome,
    passed: record.passed,
    fixture: record.fixture,
    fixture_sha256: record.fixture_sha256,
    revision: record.revision,
    binary_sha256: record.binary_sha256,
    workflow_modules_sha256: record.workflow_modules_sha256,
    counters: record.counters,
    validation_passed: validation.validation_passed,
    validation_outcome: validation.validation_outcome,
    ready_checkpoint: readiness.ready_checkpoint,
    oracle: correctness.oracle,
    oracle_evaluation: correctness.oracle_evaluation,
    oracle_readiness: correctness.oracle_readiness,
    independent_reviewers: review.independent_reviewers,
    final_passes: review.final_passes,
    final_reviews: review.final_reviews,
    initial_reviews: review.initial_reviews,
    initial_rejections: review.initial_rejections,
    duplicate_reviewer_votes: review.duplicate_reviewer_votes,
    verdicts_preserved: review.verdicts_preserved,
    rounds_preserved: review.rounds_preserved,
    fault_fired: recovery.fault_fired,
    second_resume_inert: recovery.second_resume_inert,
    before_exit_code: compile.before_exit_code,
    after_exit_code: compile.after_exit_code,
    resolutions: compile.resolutions,
    scripted_retry_authorizations: admission.scripted_retry_authorizations,
    correction_actions: admission.correction_actions,
  };
}

function emptyComparison() {
  const emptyMetric = () => ({ baseline: null, candidate: null, delta: null, comparable: false, unknown_side: null });
  return {
    outcome: {
      baseline: null, candidate: null, changed: false, declared_change: false,
      expected_change: false, unexpected: ['comparison could not be computed'],
    },
    validation: { baseline: null, candidate: null, changed: false, regression: false, improvement: false },
    readiness: { baseline: null, candidate: null, changed: false, regression: false, improvement: false },
    correctness: {
      baseline: null, candidate: null, changed: false, regression: false, improvement: false,
      grade: { baseline: null, candidate: null }, findings: [],
    },
    work: {
      metrics: Object.fromEntries(WORK_METRICS.map(([name]) => [name, emptyMetric()])),
      trials: [], pairs: 0, reduced: [], increased: [], unknown: [], inapplicable: [],
      varied: [], contradictory: [], same_outcome: false,
      savings: { eligible: false, claimed: false, reason: 'comparison could not be computed' },
    },
    problems: [],
    warnings: [],
  };
}

function trialProblems(label, trials) {
  const problems = [];
  const warnings = [];
  for (const [index, trial] of trials.entries()) {
    try {
      validateCaseRecord(trial);
    } catch (error) {
      problems.push({
        code: 'invalid-side-record',
        severity: FATAL,
        side: label,
        detail: `trial ${index + 1}${caseLabel(trial)}: ${error.message}`,
      });
    }
  }
  if (trials.length < 2) return { problems, warnings };
  const first = stabilityKey(trials[0]);
  for (let index = 1; index < trials.length; index++) {
    const next = stabilityKey(trials[index]);
    const observable = ['outcome', 'passed', 'fixture', 'fixture_sha256', 'revision', 'binary_sha256',
      'workflow_modules_sha256', 'validation_passed', 'validation_outcome', 'ready_checkpoint',
      'oracle', 'oracle_evaluation', 'oracle_readiness'];
    if (observable.some(key => !sameJson(next[key], first[key]))) {
      problems.push({
        code: 'trial-variability',
        severity: FATAL,
        side: label,
        detail: `trial ${index + 1} changed the observed result`,
      });
      continue;
    }
    const stable = ['counters', 'independent_reviewers', 'final_passes', 'final_reviews', 'initial_reviews',
      'initial_rejections', 'duplicate_reviewer_votes', 'verdicts_preserved', 'rounds_preserved',
      'fault_fired', 'second_resume_inert', 'before_exit_code', 'after_exit_code', 'resolutions',
      'scripted_retry_authorizations', 'correction_actions'];
    if (stable.some(key => !sameJson(next[key], first[key]))) {
      warnings.push({
        code: 'trial-variability',
        severity: WARNING,
        side: label,
        detail: `trial ${index + 1} changed work counters or supporting evidence`,
      });
    }
  }
  return { problems, warnings };
}

function statistics(samples) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((left, right) => left - right);
  const total = samples.reduce((sum, value) => sum + value, 0);
  const mean = total / samples.length;
  const variance = samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / samples.length;
  const middle = Math.floor(sorted.length / 2);
  return {
    count: samples.length,
    samples_ms: samples,
    mean_ms: Math.round(mean),
    median_ms: sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2),
    min_ms: sorted[0],
    max_ms: sorted.at(-1),
    range_ms: sorted.at(-1) - sorted[0],
    stdev_ms: Math.round(Math.sqrt(variance)),
  };
}

function timingFor(baselineTrials, candidateTrials, order) {
  const baseline = statistics(baselineTrials.map(record => numberOrNull(record.elapsed_ms)).filter(value => value !== null));
  const candidate = statistics(candidateTrials.map(record => numberOrNull(record.elapsed_ms)).filter(value => value !== null));
  const trials = Math.min(baselineTrials.length, candidateTrials.length);
  return {
    trials,
    order,
    baseline,
    candidate,
    delta_mean_ms: baseline && candidate ? candidate.mean_ms - baseline.mean_ms : null,
    delta_median_ms: baseline && candidate ? candidate.median_ms - baseline.median_ms : null,
    claim: trials === 1 ? 'descriptive-only' : trials > 1 ? 'paired-samples-descriptive' : 'none',
    build_time: 'excluded',
    note: 'Per-case child lifetime only; compilation, runner startup and build time are excluded.',
  };
}

function identityFor(record) {
  if (!record) return null;
  return {
    revision: record.revision,
    binary_sha256: record.binary_sha256,
    workflow_modules_sha256: record.workflow_modules_sha256,
    fixture_sha256: record.fixture_sha256,
    fixture_files_sha256: record.fixture_files_sha256,
  };
}

function identityProblems(base, cand) {
  const problems = [];
  if (!base || !cand) return problems;
  if (base.schema_version !== cand.schema_version) {
    problems.push({
      code: 'incompatible-schema', severity: FATAL, side: 'comparison',
      detail: `report schemas differ: ${base.schema_version} vs ${cand.schema_version}`,
    });
  }
  if (base.fixture_sha256 !== cand.fixture_sha256) {
    problems.push({
      code: 'fixture-identity-mismatch', severity: FATAL, side: 'comparison',
      detail: 'fixture_sha256 differs between sides',
    });
  }
  if (base.fixture !== cand.fixture) {
    problems.push({
      code: 'fixture-identity-mismatch', severity: FATAL, side: 'comparison',
      detail: `fixture label differs: ${JSON.stringify(base.fixture)} vs ${JSON.stringify(cand.fixture)}`,
    });
  }
  const files = new Set([...Object.keys(base.fixture_files_sha256 ?? {}), ...Object.keys(cand.fixture_files_sha256 ?? {})]);
  for (const file of files) {
    if (base.fixture_files_sha256?.[file] !== cand.fixture_files_sha256?.[file]) {
      problems.push({
        code: 'fixture-file-mismatch', severity: FATAL, side: 'comparison',
        detail: `fixture file digest differs: ${file}`,
      });
    }
  }
  return problems;
}

function sideFailure(label, record) {
  if (!record || record.passed) return null;
  const kind = record.failure?.kind ?? 'harness';
  const behavior = kind === 'outcome';
  return {
    code: behavior ? 'unexpected-result' : 'harness-failure',
    severity: FATAL,
    side: label,
    detail: `${label} ${behavior ? 'did not meet its expected result' : 'failed before a comparable result'} (${kind}): ${record.failure?.detail ?? record.error ?? 'no detail'}`,
  };
}

function sideMeta(meta = {}) {
  return {
    path: meta.path ?? null,
    command: meta.command ?? null,
    runs: meta.runs ?? [],
    error: meta.error ?? null,
    parse_errors: meta.parse_errors ?? [],
    trials: [],
  };
}

function dedupe(problems) {
  const seen = new Set();
  return problems.filter(problem => {
    const key = canonical([problem.code, problem.severity, problem.side ?? null, problem.detail]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function buildComparisonRecord({
  caseName,
  group = null,
  baselineTrials = [],
  candidateTrials = [],
  baselineMeta = {},
  candidateMeta = {},
  rerun = {},
  order = [],
  compareElapsedMs = null,
  problems: extraProblems = [],
  warnings: extraWarnings = [],
}) {
  const base = baselineTrials[0] ?? null;
  const cand = candidateTrials[0] ?? null;
  const problems = [...extraProblems];
  const warnings = [...extraWarnings];
  const sides = {
    baseline: sideMeta(baselineMeta),
    candidate: sideMeta(candidateMeta),
  };
  sides.baseline.trials = baselineTrials;
  sides.candidate.trials = candidateTrials;

  for (const [label, trials] of [['baseline', baselineTrials], ['candidate', candidateTrials]]) {
    const checked = trialProblems(label, trials);
    problems.push(...checked.problems);
    warnings.push(...checked.warnings);
    if (!trials.length) {
      problems.push({
        code: 'missing-side', severity: FATAL, side: label,
        detail: `no ${label} record for ${caseName}`,
      });
    }
    for (const record of trials) {
      if (record.case !== caseName) {
        problems.push({
          code: 'case-mismatch', severity: FATAL, side: label,
          detail: `record is for ${JSON.stringify(record.case)}, expected ${JSON.stringify(caseName)}`,
        });
      }
      const failure = sideFailure(label, record);
      if (failure) problems.push(failure);
      if (record.observation_status !== 'final') {
        problems.push({
          code: 'missing-final-evidence', severity: FATAL, side: label,
          detail: `${label} produced no final observation`,
        });
      }
    }
  }
  if (baselineTrials.length !== candidateTrials.length) {
    problems.push({
      code: 'trial-count-mismatch', severity: FATAL, side: 'comparison',
      detail: `baseline has ${baselineTrials.length} trial(s) but candidate has ${candidateTrials.length}`,
    });
  }
  problems.push(...identityProblems(base, cand));
  for (let index = 1; index < Math.min(baselineTrials.length, candidateTrials.length); index++) {
    problems.push(...identityProblems(baselineTrials[index], candidateTrials[index]).map(problem => ({
      ...problem,
      detail: `trial ${index + 1}: ${problem.detail}`,
    })));
  }

  let comparison;
  try {
    comparison = compareSides(baselineTrials, candidateTrials);
  } catch (error) {
    comparison = emptyComparison();
    problems.push({
      code: 'invalid-side-record', severity: FATAL, side: 'comparison',
      detail: `could not compare side records: ${error.message}`,
    });
  }
  problems.push(...comparison.problems);
  warnings.push(...comparison.warnings);

  const fatal = dedupe(problems.filter(problem => problem.severity === FATAL));
  const hasInvalid = fatal.some(problem => !REGRESSION_CODES.has(problem.code));
  const hasRegression = fatal.some(problem => REGRESSION_CODES.has(problem.code));
  const status = hasInvalid ? 'invalid'
    : hasRegression ? 'regression'
      : comparison.outcome.expected_change ? 'expected-change' : 'parity';
  const passed = status === 'parity' || status === 'expected-change';
  applyPairVerdict(comparison, status, fatal);
  const record = {
    schema_version: COMPARISON_SCHEMA_VERSION,
    kind: 'recovery-comparison',
    case: caseName,
    group,
    fixture: base?.fixture ?? cand?.fixture ?? caseName,
    fixture_sha256: base?.fixture_sha256 ?? cand?.fixture_sha256 ?? null,
    fixture_files_sha256: base?.fixture_files_sha256 ?? cand?.fixture_files_sha256 ?? {},
    status,
    passed,
    identities: {
      baseline: identityFor(base),
      candidate: identityFor(cand),
    },
    sides,
    rerun,
    elapsed_ms: compareElapsedMs === null ? null : Math.max(0, Math.round(compareElapsedMs)),
    comparison,
    timing: timingFor(baselineTrials, candidateTrials, order),
    problems: dedupe(problems),
    warnings: dedupe(warnings),
  };
  validateComparisonRecord(record);
  return record;
}

export function parseCaseRecords(text, source = 'report') {
  const records = [];
  const errors = [];
  String(text).split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      errors.push(`${source} line ${index + 1} is not JSON: ${error.message}`);
      return;
    }
    try {
      validateCaseRecord(record);
    } catch (error) {
      errors.push(`${source} line ${index + 1}${caseLabel(record)}: ${error.message}`);
      return;
    }
    records.push(record);
  });
  if (!records.length && !errors.length) errors.push(`${source} contains no JSON Lines records`);
  return { records, errors };
}

export function groupCaseRecords(records, selectedCases, source = 'report') {
  const byCase = new Map(selectedCases.map(name => [name, []]));
  const runProblems = [];
  const caseProblems = [];
  const problemsByCase = new Map(selectedCases.map(name => [name, []]));
  for (const record of records) {
    if (!byCase.has(record.case)) {
      runProblems.push({
        code: 'unexpected-record', severity: FATAL, side: source,
        detail: `${source} has a record for unselected case ${JSON.stringify(record.case)}`,
      });
      continue;
    }
    byCase.get(record.case).push(record);
  }
  for (const [name, list] of byCase) {
    if (!list.length) {
      const problem = { code: 'missing-record', severity: FATAL, side: source, detail: `${source} has no record for ${name}` };
      caseProblems.push(problem);
      problemsByCase.get(name).push(problem);
    } else if (list.length > 1) {
      const problem = {
        code: 'duplicate-record', severity: FATAL, side: source,
        detail: `${source} has ${list.length} records for ${name}`,
      };
      caseProblems.push(problem);
      problemsByCase.get(name).push(problem);
    }
  }
  return { byCase, problems: [...runProblems, ...caseProblems], problemsByCase, runProblems };
}

function invalid(path, message) {
  throw new Error(`${path} ${message}`);
}

function assertJsonValue(value, path) {
  if (value === undefined) invalid(path, 'is undefined');
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') invalid(path, `is a ${typeof value}`);
  if (typeof value === 'number' && !Number.isFinite(value)) invalid(path, 'is not a finite number');
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonValue(item, `${path}[${index}]`));
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) assertJsonValue(item, `${path}.${key}`);
  }
}

const REQUIRED_KEYS = Object.freeze([
  'schema_version', 'kind', 'case', 'group', 'fixture', 'fixture_sha256', 'fixture_files_sha256',
  'status', 'passed', 'identities', 'sides', 'rerun', 'elapsed_ms', 'comparison', 'timing',
  'problems', 'warnings',
]);

function assertWorkNames(list, path) {
  if (!Array.isArray(list)) invalid(path, 'is not an array');
  for (const [index, name] of list.entries()) {
    if (typeof name !== 'string' || !name) invalid(`${path}[${index}]`, 'is not a non-empty string');
  }
}

function assertWorkMetric(entry, path) {
  if (!isPlainObject(entry)) invalid(path, 'is not an object');
  for (const key of ['baseline', 'candidate', 'delta']) {
    if (!hasOwn(entry, key)) invalid(path, `lacks ${key}`);
    if (entry[key] !== null && typeof entry[key] !== 'number') invalid(`${path}.${key}`, 'is not a number or null');
  }
  if (typeof entry.comparable !== 'boolean') invalid(`${path}.comparable`, 'is not a boolean');
  if (![null, 'baseline', 'candidate', 'both'].includes(entry.unknown_side)) {
    invalid(`${path}.unknown_side`, 'is not baseline, candidate, both or null');
  }
}

function assertWorkMetrics(metrics, path) {
  if (!isPlainObject(metrics)) invalid(path, 'is not an object');
  for (const [name, entry] of Object.entries(metrics)) assertWorkMetric(entry, `${path}.${name}`);
}

function assertProblems(list, path) {
  if (!Array.isArray(list)) invalid(path, 'is not an array');
  for (const [index, problem] of list.entries()) {
    if (!isPlainObject(problem)) invalid(`${path}[${index}]`, 'is not an object');
    if (typeof problem.code !== 'string' || !problem.code) invalid(`${path}[${index}].code`, 'is not a non-empty string');
    if (![FATAL, WARNING].includes(problem.severity)) invalid(`${path}[${index}].severity`, 'is not fatal or warning');
    if (problem.side !== null && problem.side !== undefined
      && !['baseline', 'candidate', 'comparison'].includes(problem.side)) {
      invalid(`${path}[${index}].side`, 'is not baseline, candidate, comparison or null');
    }
    if (typeof problem.detail !== 'string' || !problem.detail) invalid(`${path}[${index}].detail`, 'is not a non-empty string');
  }
}

export function validateComparisonRecord(record) {
  if (!isPlainObject(record)) throw new Error('comparison record is not an object');
  assertJsonValue(record, 'record');
  for (const key of REQUIRED_KEYS) {
    if (!hasOwn(record, key)) invalid('record', `lacks ${key}`);
  }
  if (record.schema_version !== COMPARISON_SCHEMA_VERSION) {
    invalid('record.schema_version', `is ${JSON.stringify(record.schema_version)}, expected ${COMPARISON_SCHEMA_VERSION}`);
  }
  if (record.kind !== 'recovery-comparison') invalid('record.kind', 'is not recovery-comparison');
  if (typeof record.case !== 'string' || !record.case) invalid('record.case', 'is not a non-empty string');
  if (record.group !== null && typeof record.group !== 'string') invalid('record.group', 'is not a string or null');
  if (typeof record.fixture !== 'string' || !record.fixture) invalid('record.fixture', 'is not a non-empty string');
  if (record.fixture_sha256 !== null && (typeof record.fixture_sha256 !== 'string' || !record.fixture_sha256)) {
    invalid('record.fixture_sha256', 'is not a non-empty string or null');
  }
  if (!isPlainObject(record.fixture_files_sha256)) invalid('record.fixture_files_sha256', 'is not an object');
  if (!COMPARISON_STATUSES.includes(record.status)) invalid('record.status', 'is not a known status');
  if (typeof record.passed !== 'boolean') invalid('record.passed', 'is not a boolean');
  if (record.passed !== (record.status === 'parity' || record.status === 'expected-change')) {
    invalid('record.passed', 'does not match the status');
  }
  if (!isPlainObject(record.identities)) invalid('record.identities', 'is not an object');
  for (const side of ['baseline', 'candidate']) {
    if (!hasOwn(record.identities, side)) invalid('record.identities', `lacks ${side}`);
    const identity = record.identities[side];
    if (identity !== null) {
      if (!isPlainObject(identity)) invalid(`record.identities.${side}`, 'is not an object or null');
      for (const key of ['revision', 'binary_sha256', 'workflow_modules_sha256', 'fixture_sha256']) {
        if (!hasOwn(identity, key)) invalid(`record.identities.${side}`, `lacks ${key}`);
        if (identity[key] !== null && typeof identity[key] !== 'string') invalid(`record.identities.${side}.${key}`, 'is not a string or null');
      }
      if (!isPlainObject(identity.fixture_files_sha256)) invalid(`record.identities.${side}.fixture_files_sha256`, 'is not an object');
    }
  }
  if (!isPlainObject(record.sides)) invalid('record.sides', 'is not an object');
  for (const side of ['baseline', 'candidate']) {
    if (!isPlainObject(record.sides[side])) invalid(`record.sides.${side}`, 'is not an object');
    if (!Array.isArray(record.sides[side].trials)) invalid(`record.sides.${side}.trials`, 'is not an array');
    if (!Array.isArray(record.sides[side].runs)) invalid(`record.sides.${side}.runs`, 'is not an array');
    for (const [index, run] of record.sides[side].runs.entries()) {
      if (!isPlainObject(run)) invalid(`record.sides.${side}.runs[${index}]`, 'is not an object');
      for (const key of ['error', 'signal']) {
        if (run[key] !== null && run[key] !== undefined && typeof run[key] !== 'string') {
          invalid(`record.sides.${side}.runs[${index}].${key}`, 'is not a string or null');
        }
      }
      if (run.exit_code !== null && run.exit_code !== undefined && typeof run.exit_code !== 'number') {
        invalid(`record.sides.${side}.runs[${index}].exit_code`, 'is not a number or null');
      }
      if (!Array.isArray(run.parse_errors)) {
        invalid(`record.sides.${side}.runs[${index}].parse_errors`, 'is not an array');
      }
    }
    for (const [index, trial] of record.sides[side].trials.entries()) {
      try {
        validateCaseRecord(trial);
      } catch (error) {
        invalid(`record.sides.${side}.trials[${index}]`, `${error.message}${caseLabel(trial)}`);
      }
    }
  }
  if (!isPlainObject(record.rerun)) invalid('record.rerun', 'is not an object');
  if (record.elapsed_ms !== null && (typeof record.elapsed_ms !== 'number' || record.elapsed_ms < 0)) {
    invalid('record.elapsed_ms', 'is not a non-negative number or null');
  }
  if (!isPlainObject(record.comparison)) invalid('record.comparison', 'is not an object');
  for (const key of ['outcome', 'validation', 'readiness', 'correctness', 'work']) {
    if (!isPlainObject(record.comparison[key])) invalid(`record.comparison.${key}`, 'is not an object');
  }
  const work = record.comparison.work;
  if (!isPlainObject(work.savings)) invalid('record.comparison.work.savings', 'is not an object');
  assertWorkMetrics(work.metrics, 'record.comparison.work.metrics');
  if (!Array.isArray(work.trials)) invalid('record.comparison.work.trials', 'is not an array');
  if (!Number.isInteger(work.pairs) || work.pairs < 0) {
    invalid('record.comparison.work.pairs', 'is not a non-negative integer');
  }
  if (work.trials.length !== work.pairs) {
    invalid('record.comparison.work.pairs', 'does not match the number of paired trials');
  }
  for (const [index, trial] of work.trials.entries()) {
    const path = `record.comparison.work.trials[${index}]`;
    if (!isPlainObject(trial)) invalid(path, 'is not an object');
    if (!Number.isInteger(trial.trial) || trial.trial < 1) invalid(`${path}.trial`, 'is not a positive integer');
    assertWorkMetrics(trial.metrics, `${path}.metrics`);
    for (const key of ['reduced', 'increased', 'unknown', 'inapplicable']) {
      assertWorkNames(trial[key], `${path}.${key}`);
    }
  }
  for (const key of ['reduced', 'increased', 'unknown', 'inapplicable', 'varied', 'contradictory']) {
    assertWorkNames(work[key], `record.comparison.work.${key}`);
  }
  const savings = work.savings;
  if (typeof savings.eligible !== 'boolean') {
    invalid('record.comparison.work.savings.eligible', 'is not a boolean');
  }
  if (typeof savings.claimed !== 'boolean') {
    invalid('record.comparison.work.savings.claimed', 'is not a boolean');
  }
  if (typeof savings.reason !== 'string' || !savings.reason) {
    invalid('record.comparison.work.savings.reason', 'is not a non-empty string');
  }
  if (savings.eligible && record.status !== 'parity') {
    invalid('record.comparison.work.savings.eligible', 'is true for a comparison that is not parity');
  }
  if (savings.claimed) {
    if (record.status !== 'parity') {
      invalid('record.comparison.work.savings.claimed', 'is true for a comparison that is not parity');
    }
    if (!savings.eligible) invalid('record.comparison.work.savings.claimed', 'is true while savings are not eligible');
    if (!work.reduced.length) {
      invalid('record.comparison.work.savings.claimed', 'is true without a reduced counter');
    }
    if (work.increased.length) {
      invalid('record.comparison.work.savings.claimed', 'is true while work increased');
    }
    if (work.unknown.length) {
      invalid('record.comparison.work.savings.claimed', 'is true with unknown work counts');
    }
    if (work.contradictory.length) {
      invalid('record.comparison.work.savings.claimed', 'is true with inconsistent work evidence');
    }
    if (!work.trials.length) {
      invalid('record.comparison.work.savings.claimed', 'is true without a paired trial');
    }
    for (const name of work.reduced) {
      for (const trial of work.trials) {
        const entry = trial.metrics[name];
        if (!isPlainObject(entry) || !entry.comparable || !(entry.delta < 0)) {
          invalid('record.comparison.work.savings.claimed',
            `is true while ${name} did not decrease in every paired trial`);
        }
      }
    }
  }
  if (!isPlainObject(record.timing)) invalid('record.timing', 'is not an object');
  if (!['descriptive-only', 'paired-samples-descriptive', 'none'].includes(record.timing.claim)) {
    invalid('record.timing.claim', 'is not a known timing label');
  }
  assertProblems(record.problems, 'record.problems');
  assertProblems(record.warnings, 'record.warnings');
  const fatal = record.problems.some(problem => problem.severity === FATAL);
  if (record.passed && fatal) invalid('record.problems', 'contains a fatal problem for a passed comparison');
  if (!record.passed && !fatal) invalid('record.problems', 'lacks a fatal problem for a failed comparison');
  return record;
}

function fmt(value) {
  if (value === null || value === undefined) return 'unknown';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

export function formatTiming(record) {
  const timing = record.timing;
  if (!timing || !timing.baseline || !timing.candidate) return 'timing unavailable';
  if (timing.trials === 1) {
    return `timing ${timing.baseline.median_ms} ms vs ${timing.candidate.median_ms} ms; single trial, descriptive only (build time excluded)`;
  }
  return `timing ${timing.baseline.median_ms} ms vs ${timing.candidate.median_ms} ms median over ${timing.trials} paired trials`
    + ` (ranges ${timing.baseline.range_ms} / ${timing.candidate.range_ms} ms); descriptive only, no speed claim`;
}

const WORK_LABELS = Object.freeze({
  coder_launches: 'coder',
  reviewer_launches: 'reviewer',
  task_attempts: 'attempts',
  review_rounds: 'rounds',
  admitted_verdicts: 'votes',
  correction_reservations: 'corrections',
  mock_provider_calls: 'provider',
  scripted_retry_authorizations: 'retries',
  correction_actions: 'correction_actions',
  provider_calls_after_restarts: 'restart_calls',
  receipt_replay_coder_launches: 'replay_coder',
  receipt_replay_reviewer_launches: 'replay_reviewer',
  receipt_replay_review_rounds: 'replay_rounds',
  receipt_replay_admitted_verdicts: 'replay_votes',
  receipt_replay_mock_provider_calls: 'replay_provider',
  second_resume_coder_launches: 'resume_coder',
  second_resume_reviewer_launches: 'resume_reviewer',
  second_resume_review_rounds: 'resume_rounds',
  second_resume_admitted_verdicts: 'resume_votes',
  second_resume_mock_provider_calls: 'resume_provider',
});
const CORE_WORK = Object.freeze(['coder_launches', 'reviewer_launches', 'task_attempts', 'review_rounds',
  'admitted_verdicts', 'correction_reservations', 'scripted_retry_authorizations', 'mock_provider_calls']);

function workSummary(work) {
  const label = name => WORK_LABELS[name] ?? name;
  const unknown = work.unknown.length
    ? `; unknown: ${work.unknown.map(label).join(', ')}`
    : '';
  const contradictory = work.contradictory?.length
    ? `; inconsistent: ${work.contradictory.map(label).join(', ')}`
    : '';
  const trials = work.trials ?? [];
  if (trials.length > 1) {
    const changed = Object.entries(work.metrics).filter(([name, entry]) =>
      (entry.comparable && entry.delta !== 0)
      || work.varied?.includes(name)
      || trials.some(trial => trial.metrics[name]?.comparable && trial.metrics[name].delta !== 0));
    if (!changed.length) {
      const stable = CORE_WORK.map(name => {
        const entry = work.metrics[name];
        return `${label(name)} ${entry.comparable ? entry.candidate : 'unknown'}`;
      }).join(', ');
      return `work unchanged over ${trials.length} paired trials (${stable}${unknown}${contradictory})`;
    }
    const parts = changed.map(([name, entry]) => {
      const deltas = trials.map(trial => fmt(trial.metrics[name]?.delta));
      const flags = [];
      if (work.varied?.includes(name)) flags.push('varied');
      if (work.increased?.includes(name)) flags.push('increased');
      return `${label(name)} ${fmt(entry.baseline)} -> ${fmt(entry.candidate)}`
        + ` (trial deltas ${deltas.join(', ')}${flags.length ? `; ${flags.join(', ')}` : ''})`;
    });
    return `work ${parts.join(', ')}${unknown}${contradictory}`;
  }
  const changed = Object.entries(work.metrics).filter(([, entry]) => entry.comparable && entry.delta !== 0);
  if (!changed.length) {
    const stable = CORE_WORK.map(name => {
      const entry = work.metrics[name];
      return `${label(name)} ${entry.comparable ? entry.candidate : 'unknown'}`;
    }).join(', ');
    return `work unchanged (${stable}${unknown}${contradictory})`;
  }
  const parts = changed.map(([name, entry]) => `${label(name)} ${fmt(entry.baseline)} -> ${fmt(entry.candidate)}`);
  return `work ${parts.join(', ')}${unknown}${contradictory}`;
}

export function formatPairSummary(record) {
  const comparison = record.comparison;
  const status = record.status === 'expected-change' ? 'EXPECTED CHANGE' : record.status.toUpperCase();
  const details = [];
  if (comparison.outcome.changed) {
    details.push(`outcome ${fmt(comparison.outcome.baseline?.observed)} -> ${fmt(comparison.outcome.candidate?.observed)}${comparison.outcome.expected_change ? ' (declared)' : ''}`);
  } else {
    details.push(`outcome ${fmt(comparison.outcome.candidate?.observed)}`);
  }
  const validationKnown = comparison.validation.baseline?.passed !== null
    || comparison.validation.candidate?.passed !== null;
  if (validationKnown || comparison.validation.regression) {
    details.push(comparison.validation.changed
      ? `validation ${fmt(comparison.validation.baseline?.passed)} -> ${fmt(comparison.validation.candidate?.passed)}`
      : `validation ${fmt(comparison.validation.candidate?.passed)}`);
  }
  const readinessKnown = comparison.readiness.baseline?.applied !== null
    || comparison.readiness.candidate?.applied !== null;
  if (readinessKnown || comparison.readiness.regression) {
    details.push(comparison.readiness.changed
      ? `readiness ${fmt(comparison.readiness.baseline?.applied)} -> ${fmt(comparison.readiness.candidate?.applied)}`
      : `readiness ${fmt(comparison.readiness.candidate?.applied)}`);
  }
  const correctnessKnown = comparison.correctness.baseline?.evaluation !== null
    || comparison.correctness.candidate?.evaluation !== null
    || comparison.correctness.findings.length > 0;
  if (correctnessKnown || comparison.correctness.regression) {
    details.push(comparison.correctness.changed
      ? `correctness ${fmt(comparison.correctness.baseline?.evaluation)} -> ${fmt(comparison.correctness.candidate?.evaluation)}`
      : `correctness ${fmt(comparison.correctness.candidate?.evaluation)}`);
  }
  details.push(workSummary(comparison.work));
  details.push(comparison.work.savings.claimed
    ? `savings claimed: ${comparison.work.reduced.join(', ')}`
    : `savings none (${comparison.work.savings.reason})`);
  const lines = [`${status} ${record.case}${record.group ? ` [${record.group}]` : ''}: ${details.join('; ')}`];
  lines.push(`  ${formatTiming(record)}`);
  for (const finding of comparison.correctness.findings) lines.push(`  finding: ${finding.detail}`);
  for (const problem of record.problems.filter(item => item.severity === FATAL)) lines.push(`  problem: ${problem.detail}`);
  for (const warning of record.warnings) lines.push(`  warning: ${warning.detail}`);
  return lines.join('\n');
}

export function comparisonSummary(records, elapsedMs = null) {
  const counts = Object.fromEntries(COMPARISON_STATUSES.map(status => [status, 0]));
  for (const record of records) counts[record.status] += 1;
  return `${counts.parity} parity, ${counts['expected-change']} expected change, `
    + `${counts.regression} regression, ${counts.invalid} invalid, ${records.length} compared`
    + (elapsedMs === null ? '' : ` in ${Math.round(elapsedMs)} ms`);
}

