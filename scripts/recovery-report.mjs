// Pure report shaping and validation for scripts/check-recovery.mjs.
// Keep this module free of process spawning so representative records can be
// validated without building the Rust binary or running a fixture.

import { cases, EXPECTED_OUTCOMES, requiredObservations as registeredObservations, unmetObservations } from './recovery-cases.mjs';

export const REPORT_SCHEMA_VERSION = 2;

export const FAILURE_KINDS = Object.freeze([
  'timeout',
  'interrupted',
  'crash',
  'exit',
  'fixture',
  'harness',
  'outcome',
  'observation',
]);

const COUNTER_FIELDS = Object.freeze([
  ['coder_launches', 'coder_launches'],
  ['reviewer_launches', 'full_reviewer_launches'],
  ['task_attempts', 'coding_attempts'],
  ['review_rounds', 'review_rounds'],
  ['admitted_verdicts', 'admitted_verdicts'],
  ['correction_reservations', 'correction_calls_reserved'],
  ['mock_provider_calls', 'mock_provider_calls'],
]);
const COUNTER_NAMES = Object.freeze(COUNTER_FIELDS.map(([name]) => name));
const RECEIPT_COUNTERS = Object.freeze(['coder_launches', 'coding_attempts', 'full_reviewer_launches',
  'review_rounds', 'admitted_verdicts', 'correction_calls_reserved', 'mock_provider_calls']);

const EVIDENCE_FIELDS = Object.freeze({
  workflow: ['workflow_state', 'phase', 'recovery_outcome'],
  admission: ['admitted_verdicts', 'conflicting_reviewer_verdicts', 'correction_calls_reserved',
    'correction_actions', 'scripted_retry_authorizations'],
  review: ['review_rounds', 'full_reviewer_launches', 'coder_launches', 'coding_attempts',
    'independent_reviewers', 'final_passes', 'final_reviews', 'initial_reviews', 'initial_rejections',
    'succeeded_reviewer_attempts', 'duplicate_reviewer_votes', 'verdicts_preserved', 'rounds_preserved'],
  validation: ['validation_passed', 'validation_outcome', 'validation_sha'],
  readiness: ['ready_checkpoint'],
  correctness: ['oracle', 'oracle_evaluation', 'oracle_readiness', 'oracle_status', 'oracle_signal',
    'oracle_error', 'oracle_workflow'],
  recovery: ['fault_fired', 'fault_scenario', 'fault_point', 'second_resume_inert',
    'transport_blocker', 'first_turn_preserved', 'incomplete_passed', 'incomplete_findings',
    'incomplete_unverified', 'rejected_attempt_outcome', 'peer_verdicts', 'peer_verdicts_preserved',
    'current_round_verdicts', 'provider_calls_after_restarts', 'retry_candidates', 'remedy', 'blocked',
    'affected_attempt_id', 'calls_used', 'calls_limit', 'remaining_calls',
    'coder_timeouts', 'salvaged_attempts', 'preserved_files', 'partial_reviews',
    'none_provided_reviews', 'delivered_contains_original', 'replacement_submitted', 'replay_inert'],
  compile: ['before_exit_code', 'after_exit_code', 'assertion_failure', 'build_error', 'inconclusive',
    'resolutions', 'unsupported_resolution_rejected'],
});
const SHA_FIELDS = Object.freeze(['delivered', 'validation', 'reviewed', 'before', 'after', 'evaluated']);

const hasOwn = (value, key) => value !== null && typeof value === 'object' && Object.hasOwn(value, key);
const valueOf = (source, key) => hasOwn(source, key) ? source[key] : null;
const pick = (source, keys) => Object.fromEntries(keys.map(key => [key, valueOf(source, key)]));
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
const sameValue = (left, right) => canonical(left) === canonical(right);
const outcomeMatches = (observed, expected) => Array.isArray(expected)
  ? expected.includes(observed)
  : observed === expected;
const expectedOutcomes = value => Array.isArray(value) ? value : [value];

function counterSnapshot(observation) {
  return Object.fromEntries(COUNTER_FIELDS.map(([name, field]) => [name, valueOf(observation, field)]));
}

function counterDelta(before, after) {
  if (!before || !after) return null;
  return Object.fromEntries(COUNTER_FIELDS.map(([name, field]) => {
    const from = valueOf(before, field);
    const to = valueOf(after, field);
    return [name, typeof from === 'number' && typeof to === 'number' ? to - from : null];
  }));
}

// The pre-v2 receipt replay delta keeps its raw observation field names so an
// existing consumer can read it without a migration.
export function receiptReplayDelta(observations, final) {
  const baseline = observations.find(row => row?.point === 'before_receipt_replay');
  if (!baseline || !final) return null;
  return Object.fromEntries(RECEIPT_COUNTERS.map(key => {
    const from = valueOf(baseline, key);
    const to = valueOf(final, key);
    return [key, typeof from === 'number' && typeof to === 'number' ? to - from : null];
  }));
}

export function secondResumeDelta(observations, final) {
  return counterDelta(observations.find(row => row?.point === 'before_second_resume'), final);
}

export function sanitizeFailure(detail, { sandbox = null, checkout = null, target = null, tmpRoot = null } = {}) {
  if (detail === null || detail === undefined) return null;
  let text = String(detail);
  for (const [path, replacement] of [[sandbox, '<sandbox>'], [checkout, '<checkout>'], [target, '<target>']]) {
    if (typeof path === 'string' && path) text = text.split(path).join(replacement);
  }
  if (typeof tmpRoot === 'string' && tmpRoot) {
    const escaped = tmpRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`${escaped}/tesselate-(?:check|reasoning)-[A-Za-z0-9._-]+`, 'g'), '<fixture-root>');
  }
  text = text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>')
    .replace(/\b(?:sk|ghp|gho|ghs|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}/gi, '<redacted-token>')
    .replace(/\b(?:[A-Z][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD))=([^\s]+)/g, match => match.split('=')[0] + '=<redacted>')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 500 ? `${text.slice(0, 497)}...` : text;
}

function evidenceFor(final) {
  return Object.fromEntries(Object.entries(EVIDENCE_FIELDS).map(([category, fields]) => [category, pick(final, fields)]));
}

function shasFor(final) {
  const delivered = valueOf(final, 'delivered_sha');
  const validation = valueOf(final, 'validation_sha');
  return {
    delivered,
    validation,
    reviewed: valueOf(final, 'reviewed_sha'),
    before: valueOf(final, 'before_sha'),
    after: valueOf(final, 'after_sha'),
    evaluated: validation ?? delivered,
  };
}

function observationStatus(observations, final) {
  if (final) return 'final';
  return observations.length ? 'partial' : 'none';
}

export function buildCaseRecord({
  caseName,
  group = null,
  identity = {},
  passed,
  elapsedMs,
  expectedOutcome = null,
  observations = [],
  requiredObservations = null,
  failure = null,
  redactions = {},
}) {
  const final = observations.find(row => row?.point === 'final') ?? null;
  const detail = failure ? sanitizeFailure(failure.detail, redactions) || 'case failed without detail' : null;
  const record = {
    schema_version: REPORT_SCHEMA_VERSION,
    case: caseName,
    group,
    revision: identity.revision ?? null,
    fixture: final?.fixture ?? caseName,
    fixture_sha256: identity.fixture_sha256 ?? null,
    fixture_files_sha256: identity.fixture_files_sha256 ?? {},
    binary_sha256: identity.binary_sha256 ?? null,
    workflow_modules_sha256: identity.workflow_modules_sha256 ?? null,
    node_version: identity.node_version ?? null,
    runtime: identity.runtime ?? null,
    passed: Boolean(passed),
    elapsed_ms: Math.max(0, Math.round(elapsedMs)),
    expected_outcome: expectedOutcome,
    observed_outcome: final ? final.recovery_outcome ?? final.workflow_state ?? null : null,
    observation_status: observationStatus(observations, final),
    required_observations: requiredObservations ?? registeredObservations(caseName),
    observations,
    counters: counterSnapshot(final),
    receipt_replay_delta: receiptReplayDelta(observations, final),
    second_resume_delta: secondResumeDelta(observations, final),
    evidence: evidenceFor(final),
    shas: shasFor(final),
    error: detail,
    failure: failure ? { kind: failure.kind, detail } : null,
  };
  validateCaseRecord(record);
  return record;
}

const REQUIRED_KEYS = Object.freeze([
  'schema_version', 'case', 'group', 'revision', 'fixture', 'fixture_sha256', 'fixture_files_sha256',
  'binary_sha256', 'workflow_modules_sha256', 'node_version', 'runtime', 'passed', 'elapsed_ms',
  'expected_outcome', 'observed_outcome', 'observation_status', 'required_observations', 'observations',
  'counters', 'receipt_replay_delta', 'second_resume_delta', 'evidence', 'shas', 'error', 'failure',
]);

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

function assertCounters(value, names, path) {
  if (!isPlainObject(value)) invalid(path, 'is not an object');
  for (const name of names) {
    if (!hasOwn(value, name)) invalid(path, `lacks ${name}`);
    if (value[name] !== null && typeof value[name] !== 'number') invalid(`${path}.${name}`, 'is not a number or null');
  }
  for (const key of Object.keys(value)) {
    if (!names.includes(key)) invalid(path, `has unknown field ${key}`);
  }
}

function assertDerivedDelta(actual, expected, names, path) {
  if (expected === null) {
    if (actual !== null) invalid(path, 'is not null without the source observations');
    return;
  }
  assertCounters(actual, names, path);
  for (const name of names) {
    if (actual[name] !== expected[name]) invalid(`${path}.${name}`, 'does not match the source observations');
  }
}

export function validateCaseRecord(record) {
  if (!isPlainObject(record)) throw new Error('report record is not an object');
  assertJsonValue(record, 'record');
  for (const key of REQUIRED_KEYS) {
    if (!hasOwn(record, key)) invalid('record', `lacks ${key}`);
  }
  if (record.schema_version !== REPORT_SCHEMA_VERSION) {
    invalid('record.schema_version', `is ${JSON.stringify(record.schema_version)}, expected ${REPORT_SCHEMA_VERSION}`);
  }
  if (typeof record.case !== 'string' || !record.case) invalid('record.case', 'is not a non-empty string');
  if (record.group !== null && typeof record.group !== 'string') invalid('record.group', 'is not a string or null');
  if (record.revision !== null && typeof record.revision !== 'string') invalid('record.revision', 'is not a string or null');
  if (typeof record.fixture !== 'string' || !record.fixture) invalid('record.fixture', 'is not a non-empty string');
  for (const key of ['fixture_sha256', 'binary_sha256', 'workflow_modules_sha256', 'node_version']) {
    if (typeof record[key] !== 'string' || !record[key]) invalid(`record.${key}`, 'is not a non-empty string');
  }
  if (!isPlainObject(record.fixture_files_sha256)) invalid('record.fixture_files_sha256', 'is not an object');
  for (const [file, digest] of Object.entries(record.fixture_files_sha256)) {
    if (typeof digest !== 'string' || !digest) invalid(`record.fixture_files_sha256.${file}`, 'is not a non-empty string');
  }
  if (!isPlainObject(record.runtime)) invalid('record.runtime', 'is not an object');
  for (const key of ['node', 'platform', 'arch']) {
    if (typeof record.runtime[key] !== 'string' || !record.runtime[key]) invalid(`record.runtime.${key}`, 'is not a non-empty string');
  }
  if (typeof record.passed !== 'boolean') invalid('record.passed', 'is not a boolean');
  if (typeof record.elapsed_ms !== 'number' || !Number.isFinite(record.elapsed_ms) || record.elapsed_ms < 0) {
    invalid('record.elapsed_ms', 'is not a non-negative finite number');
  }
  if (record.expected_outcome !== null && typeof record.expected_outcome !== 'string'
    && !(Array.isArray(record.expected_outcome) && record.expected_outcome.every(item => typeof item === 'string'))) {
    invalid('record.expected_outcome', 'is not a string, string array or null');
  }
  if (record.expected_outcome !== null
    && !expectedOutcomes(record.expected_outcome).every(outcome => EXPECTED_OUTCOMES.includes(outcome))) {
    invalid('record.expected_outcome', 'names an unknown workflow outcome');
  }
  if (record.observed_outcome !== null && typeof record.observed_outcome !== 'string') {
    invalid('record.observed_outcome', 'is not a string or null');
  }
  if (!['final', 'partial', 'none'].includes(record.observation_status)) {
    invalid('record.observation_status', 'is not final, partial or none');
  }
  if (!Array.isArray(record.required_observations) || !record.required_observations.every(item => typeof item === 'string')) {
    invalid('record.required_observations', 'is not a string array');
  }
  if (!Array.isArray(record.observations)) invalid('record.observations', 'is not an array');
  const finals = record.observations.filter(row => isPlainObject(row) && row.point === 'final');
  if (finals.length > 1) invalid('record.observations', 'has more than one final observation');
  for (const [index, observation] of record.observations.entries()) {
    if (!isPlainObject(observation) || typeof observation.point !== 'string' || !observation.point) {
      invalid(`record.observations[${index}]`, 'is not an observation with a point');
    }
  }
  const final = finals[0] ?? null;
  if (record.observation_status !== observationStatus(record.observations, final)) {
    invalid('record.observation_status', 'does not match the observations');
  }
  if (record.passed && !final) invalid('record.passed', 'is true without a final observation');
  const expectedObserved = final ? final.recovery_outcome ?? final.workflow_state ?? null : null;
  if (record.observed_outcome !== expectedObserved) invalid('record.observed_outcome', 'does not match the final observation');
  const expectedRequired = registeredObservations(record.case);
  if (!sameValue(record.required_observations, expectedRequired)) {
    invalid('record.required_observations', cases.has(record.case)
      ? 'does not match the registered case evidence'
      : 'is not empty for an unregistered case');
  }
  const replay = receiptReplayDelta(record.observations, final);
  const secondResume = secondResumeDelta(record.observations, final);
  const unmet = unmetObservations(record.case, final, { observations: record.observations, replay });
  if (record.passed) {
    if (record.expected_outcome === null) invalid('record.expected_outcome', 'is null for a passing record');
    if (!outcomeMatches(record.observed_outcome, record.expected_outcome)) {
      invalid('record.observed_outcome', 'does not match the declared expectation');
    }
    if (unmet.length) {
      invalid('record.required_observations', `not met by the final observation: ${unmet.join('; ')}`);
    }
  }
  if (record.fixture !== (final?.fixture ?? record.case)) {
    invalid('record.fixture', 'does not match the final observation');
  }
  assertCounters(record.counters, COUNTER_NAMES, 'record.counters');
  const expectedCounters = counterSnapshot(final);
  for (const name of COUNTER_NAMES) {
    if (record.counters[name] !== expectedCounters[name]) invalid(`record.counters.${name}`, 'does not match the final observation');
  }
  assertDerivedDelta(record.receipt_replay_delta, replay, RECEIPT_COUNTERS, 'record.receipt_replay_delta');
  assertDerivedDelta(record.second_resume_delta, secondResume, COUNTER_NAMES, 'record.second_resume_delta');
  if (!isPlainObject(record.evidence)) invalid('record.evidence', 'is not an object');
  const expectedEvidence = evidenceFor(final);
  for (const [category, fields] of Object.entries(EVIDENCE_FIELDS)) {
    if (!hasOwn(record.evidence, category) || !isPlainObject(record.evidence[category])) {
      invalid(`record.evidence.${category}`, 'is missing or not an object');
    }
    for (const field of fields) {
      if (!hasOwn(record.evidence[category], field)) invalid(`record.evidence.${category}`, `lacks ${field}`);
      if (!sameValue(record.evidence[category][field], expectedEvidence[category][field])) {
        invalid(`record.evidence.${category}.${field}`, 'does not match the final observation');
      }
    }
    for (const key of Object.keys(record.evidence[category])) {
      if (!fields.includes(key)) invalid(`record.evidence.${category}`, `has unknown field ${key}`);
    }
  }
  for (const category of Object.keys(record.evidence)) {
    if (!hasOwn(EVIDENCE_FIELDS, category)) invalid('record.evidence', `has unknown category ${category}`);
  }
  if (!isPlainObject(record.shas)) invalid('record.shas', 'is not an object');
  const expectedShas = shasFor(final);
  for (const field of SHA_FIELDS) {
    if (!hasOwn(record.shas, field)) invalid('record.shas', `lacks ${field}`);
    if (record.shas[field] !== null && typeof record.shas[field] !== 'string') invalid(`record.shas.${field}`, 'is not a string or null');
    if (record.shas[field] !== expectedShas[field]) invalid(`record.shas.${field}`, 'does not match the final observation');
  }
  for (const field of Object.keys(record.shas)) {
    if (!SHA_FIELDS.includes(field)) invalid('record.shas', `has unknown field ${field}`);
  }
  if (record.error !== null && typeof record.error !== 'string') invalid('record.error', 'is not a string or null');
  if (record.failure !== null) {
    if (!isPlainObject(record.failure)) invalid('record.failure', 'is not an object or null');
    if (!FAILURE_KINDS.includes(record.failure.kind)) invalid('record.failure.kind', 'is not a known failure kind');
    if (typeof record.failure.detail !== 'string' || !record.failure.detail) invalid('record.failure.detail', 'is not a non-empty string');
    if (record.passed) invalid('record.passed', 'is true for a failed record');
    if (record.error !== record.failure.detail) invalid('record.error', 'does not match the failure detail');
    if (record.failure.kind === 'outcome') {
      if (!final || record.expected_outcome === null || outcomeMatches(record.observed_outcome, record.expected_outcome)) {
        invalid('record.failure.kind', 'is outcome without an observed outcome that differs from the expectation');
      }
    } else if (record.failure.kind === 'observation') {
      if (!final) invalid('record.failure.kind', 'is observation without a final observation');
      if (record.expected_outcome === null || !outcomeMatches(record.observed_outcome, record.expected_outcome)) {
        invalid('record.failure.kind', 'is observation but the observed outcome does not meet the expectation');
      }
      if (!unmet.length) invalid('record.failure.kind', 'is observation but every required observation is met');
    }
  } else {
    if (!record.passed) invalid('record.passed', 'is false without a failure');
    if (record.error !== null) invalid('record.error', 'is set without a failure');
  }
  return record;
}

export function parseReportLines(text, source = 'report') {
  const records = [];
  String(text).split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      throw new Error(`${source} line ${index + 1} is not JSON: ${error.message}`);
    }
    try {
      validateCaseRecord(record);
    } catch (error) {
      const label = typeof record?.case === 'string' && /^[\w.-]{1,100}$/.test(record.case)
        ? ` (case ${record.case})`
        : '';
      throw new Error(`${source} line ${index + 1}${label}: ${error.message}`);
    }
    records.push(record);
  });
  if (!records.length) throw new Error(`${source} contains no JSON Lines records`);
  return records;
}

export function reportSummary(records, elapsedMs = null) {
  const passed = records.filter(record => record.passed).length;
  const failed = records.length - passed;
  const groups = new Set(records.map(record => record.group).filter(Boolean)).size;
  return `${passed} passed, ${failed} failed, ${records.length} attempted${groups ? `, ${groups} group${groups === 1 ? '' : 's'}` : ''}${elapsedMs === null ? '' : ` in ${Math.round(elapsedMs)} ms`}`;
}
