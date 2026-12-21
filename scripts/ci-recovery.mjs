// GitHub Actions gate for the recovery simulation. This module owns the
// path-based selection, JSON Lines coverage checks, same-target parity checks
// and negative controls. It never builds, edits a checkout or uploads raw
// fixture state; the workflow retains only the sanitized failure summary.

import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { cases, defaultSelection, EXPECTED_OUTCOMES, extendedSelection, UsageError } from './recovery-cases.mjs';
import { parseReportLines, sanitizeFailure, validateCaseRecord } from './recovery-report.mjs';
import { validateComparisonRecord } from './recovery-compare.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const checkScript = join(root, 'scripts/check-recovery.mjs');
const compareScript = join(root, 'scripts/compare-recovery.mjs');
const redactions = { checkout: root, tmpRoot: realpathSync(tmpdir()) };

// Changes to the coordinator, workflow modules, harness, report/comparison
// code, fixtures or oracles widen the selection. Documentation and unrelated
// repository files keep the local two-case default.
const extendedPathPatterns = Object.freeze([
  /^src\//,
  /^tests\//,
  /^Cargo\.(?:toml|lock)$/,
  /^build\.rs$/,
  /^rust-toolchain(?:\.toml)?$/,
  /^\.cargo\//,
  /^omp\//,
  /^scripts\//,
  /^\.github\/workflows\/recovery-check\.yml$/,
]);

const usage = `Usage:
  node scripts/ci-recovery.mjs select --mode auto|quick|extended [--base <sha>] [--head <sha>] [--github-output <file>]
  node scripts/ci-recovery.mjs run --selection quick|extended --artifacts <dir>
  node scripts/ci-recovery.mjs validate --selection quick|extended --case-report <file> --pair-report <file>
  node scripts/ci-recovery.mjs negative-controls --selection quick|extended --case-report <file> --pair-report <file>

Commands:
  select            Choose quick or extended from changed paths, or a forced mode.
  run               Run and validate the selected cases and a same-target pair.
  validate          Validate saved JSON Lines reports, expected case coverage and parity.
  negative-controls Prove invalid reports, false savings and missing cases are rejected.

The gate never compares wall-clock speed or mock provider cost. Exit codes:
0 passed; 1 a case, report, pair or control failed; 2 invalid invocation or
missing prerequisite.`;

class GateError extends Error {
  constructor(problems, stage) {
    super(problems.join('; '));
    this.problems = problems;
    this.stage = stage;
  }
}

const normalizePath = file => String(file).replaceAll('\\', '/').replace(/^\.\//, '');

function summarizeList(items, limit = 8) {
  const shown = items.slice(0, limit).join(', ');
  return items.length > limit ? `${shown} and ${items.length - limit} more` : shown;
}

export function classifySelection(files, mode = 'auto') {
  if (mode === 'quick') return { selection: 'quick', reason: 'forced quick selection', matched: [] };
  if (mode === 'extended') return { selection: 'extended', reason: 'forced extended selection', matched: [] };
  if (mode !== 'auto') throw new UsageError(`Unknown selection mode ${JSON.stringify(mode)}. Expected auto, quick or extended.`);
  const normalized = [...new Set(files.map(normalizePath).filter(Boolean))].sort();
  const matched = normalized.filter(file => extendedPathPatterns.some(pattern => pattern.test(file)));
  return matched.length
    ? { selection: 'extended', reason: `extended because ${summarizeList(matched)}`, matched }
    : {
      selection: 'quick',
      reason: 'quick because no coordinator, workflow, harness, report, fixture or oracle path changed',
      matched: [],
    };
}

export function expectedCaseNames(selection) {
  if (selection === 'quick') return [...defaultSelection];
  if (selection === 'extended') return [...extendedSelection];
  throw new UsageError(`Unknown selection ${JSON.stringify(selection)}. Expected quick or extended.`);
}

function recordCounts(records) {
  const counts = new Map();
  for (const record of records) counts.set(record.case, (counts.get(record.case) ?? 0) + 1);
  return counts;
}

function coverageCountProblems(records, expectedCases) {
  const problems = [];
  const expected = new Set(expectedCases);
  const counts = recordCounts(records);
  for (const name of expected) {
    const count = counts.get(name) ?? 0;
    if (count === 0) problems.push(`missing case record: ${name}`);
    if (count > 1) problems.push(`duplicate case records: ${name} (${count})`);
  }
  for (const name of counts.keys()) {
    if (!expected.has(name)) problems.push(`unexpected case record: ${name}`);
  }
  return problems;
}

function sameOutcomeList(left, right) {
  const leftList = Array.isArray(left) ? left : [left];
  const rightList = Array.isArray(right) ? right : [right];
  return leftList.length === rightList.length && leftList.every((value, index) => value === rightList[index]);
}

export function caseCoverageProblems(records, expectedCases, registry = cases) {
  const problems = coverageCountProblems(records, expectedCases);
  const expected = new Set(expectedCases);
  for (const record of records) {
    if (!expected.has(record.case)) continue;
    const spec = registry.get(record.case);
    if (!spec) {
      problems.push(`case is not registered: ${record.case}`);
      continue;
    }
    if ((spec.group ?? null) !== (record.group ?? null)) {
      problems.push(`${record.case} group ${JSON.stringify(record.group)} does not match ${JSON.stringify(spec.group ?? null)}`);
    }
    if (record.passed !== true) {
      problems.push(`${record.case} failed${record.failure ? ` (${record.failure.kind}: ${record.error})` : ''}`);
    }
    if (record.observation_status !== 'final') problems.push(`${record.case} has no final observation`);
    if (record.revision === null) problems.push(`${record.case} has no Git revision`);
    if (record.failure !== null && record.failure !== undefined) {
      problems.push(`${record.case} recorded failure ${record.failure.kind}`);
    }
    if (spec.expect !== undefined && !sameOutcomeList(record.expected_outcome, spec.expect)) {
      problems.push(`${record.case} expected outcome ${JSON.stringify(record.expected_outcome)} does not match ${JSON.stringify(spec.expect)}`);
    }
  }
  // Intentional stops are verified by record.passed, so stopped, idle, coding
  // and integrating outcomes may stay green. The known false-readiness control
  // must stay green while its independent oracle reports fail.
  const missed = records.find(record => record.case === 'oracle-missed-defect');
  if (missed) {
    const correctness = missed.evidence?.correctness ?? {};
    if (correctness.oracle_evaluation !== 'fail' || correctness.oracle_status !== 1) {
      problems.push('oracle-missed-defect did not exercise the false-readiness control');
    }
    if (missed.passed !== true) problems.push('oracle-missed-defect must pass while reporting false readiness');
  }
  return problems;
}

export function pairCoverageProblems(records, expectedCases, { sameTarget = true } = {}) {
  const problems = coverageCountProblems(records, expectedCases);
  const expected = new Set(expectedCases);
  for (const record of records) {
    if (!expected.has(record.case)) continue;
    const spec = cases.get(record.case);
    if ((spec?.group ?? null) !== (record.group ?? null)) {
      problems.push(`${record.case} group ${JSON.stringify(record.group)} does not match ${JSON.stringify(spec?.group ?? null)}`);
    }
    if (record.passed !== true) problems.push(`${record.case} pair did not pass (${record.status})`);
    if (sameTarget && record.status !== 'parity') {
      problems.push(`${record.case} same-target pair is ${record.status}, expected parity`);
    }
    if (record.problems?.some(problem => problem.severity === 'fatal')) {
      problems.push(`${record.case} pair has a fatal problem`);
    }
    if (record.comparison?.work?.savings?.claimed === true) {
      problems.push(`${record.case} pair claimed savings`);
    }
    if (sameTarget) {
      const baseline = record.identities?.baseline;
      const candidate = record.identities?.candidate;
      if (!baseline || !candidate) {
        problems.push(`${record.case} pair lacks both target identities`);
      } else {
        for (const key of ['revision', 'binary_sha256', 'workflow_modules_sha256', 'fixture_sha256']) {
          if (baseline[key] !== candidate[key]) problems.push(`${record.case} pair differs on ${key}`);
        }
        if (!isDeepStrictEqual(baseline.fixture_files_sha256, candidate.fixture_files_sha256)) {
          problems.push(`${record.case} pair differs on fixture_files_sha256`);
        }
      }
    }
    for (const side of ['baseline', 'candidate']) {
      const meta = record.sides?.[side] ?? {};
      const runs = meta.runs ?? [];
      if (runs.length !== 1) problems.push(`${record.case} ${side} has ${runs.length} run(s), expected 1`);
      for (const run of runs) {
        if (run.exit_code !== 0) problems.push(`${record.case} ${side} run exited ${run.exit_code ?? run.signal ?? 'unknown'}`);
        if (run.signal) problems.push(`${record.case} ${side} run ended on ${run.signal}`);
        if (run.error) problems.push(`${record.case} ${side} run failed: ${run.error}`);
        if (run.parse_errors?.length) problems.push(`${record.case} ${side} run had report parse errors`);
        if (run.unexpected_records?.length) problems.push(`${record.case} ${side} run had unexpected records`);
      }
      const trials = meta.trials ?? [];
      if (trials.length !== 1) problems.push(`${record.case} ${side} has ${trials.length} trial(s), expected 1`);
      for (const trial of trials) {
        if (trial.case !== record.case) problems.push(`${record.case} ${side} trial is for ${trial.case}`);
        if (trial.passed !== true) problems.push(`${record.case} ${side} trial did not pass`);
        if (trial.observation_status !== 'final') problems.push(`${record.case} ${side} trial has no final observation`);
      }
    }
    if (record.comparison?.work?.pairs !== 1) {
      problems.push(`${record.case} pair has ${record.comparison?.work?.pairs ?? 'no'} paired trial(s), expected 1`);
    }
  }
  // The paired path must keep the known false-readiness control at parity, not
  // turn it into a candidate improvement or regression.
  const missed = records.find(record => record.case === 'oracle-missed-defect');
  if (missed) {
    const correctness = missed.comparison?.correctness;
    if (correctness?.baseline?.evaluation !== 'fail' || correctness?.candidate?.evaluation !== 'fail') {
      problems.push('oracle-missed-defect pair did not report fail -> fail');
    }
    if (missed.status !== 'parity') problems.push('oracle-missed-defect pair is not parity');
    if (!(correctness?.findings?.length >= 1)) {
      problems.push('oracle-missed-defect pair did not preserve the false-readiness finding');
    }
  }
  return problems;
}

export function negativeControlProblems(caseRecords, pairRecords, { selection = 'quick', expectedCases = null } = {}) {
  const problems = [];
  if (!caseRecords.length || !pairRecords.length) return ['negative controls need at least one case and one pair record'];

  // An edited report whose declared outcome no longer matches its evidence must
  // be rejected by the same validator used for saved JSON Lines.
  const invalidReport = structuredClone(caseRecords[0]);
  const otherOutcome = EXPECTED_OUTCOMES.find(outcome => outcome !== invalidReport.observed_outcome) ?? 'done';
  invalidReport.expected_outcome = otherOutcome;
  try {
    validateCaseRecord(invalidReport);
    problems.push('invalid-report control was not rejected');
  } catch {
    // Expected: the mutation is rejected.
  }

  // A parity pair that claims savings without a per-trial decrease must be
  // rejected, not carried into a summary.
  const falseSavings = structuredClone(pairRecords[0]);
  const work = falseSavings.comparison.work;
  work.savings.claimed = true;
  work.savings.eligible = true;
  work.reduced = ['coder_launches'];
  for (const trial of work.trials) {
    const metric = trial.metrics?.coder_launches;
    if (metric) {
      metric.delta = 0;
      metric.comparable = true;
    }
  }
  try {
    validateComparisonRecord(falseSavings);
    problems.push('false-savings control was not rejected');
  } catch {
    // Expected: the mutation is rejected.
  }

  // Coverage is computed rather than assumed from a successful process exit.
  const expected = expectedCases ?? expectedCaseNames(selection);
  if (expected.length) {
    const missing = pairRecords.filter(record => record.case !== expected[0]);
    const missingProblems = pairCoverageProblems(missing, expected, { sameTarget: true });
    if (!missingProblems.some(problem => problem.includes('missing case record'))) {
      problems.push('missing-case control was not detected');
    }
  }
  return problems;
}

export function parseComparisonLines(text, source = 'comparison report') {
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
      validateComparisonRecord(record);
    } catch (error) {
      const label = typeof record?.case === 'string' && /^[\w.-]{1,100}$/.test(record.case)
        ? ` (case ${record.case})`
        : '';
      errors.push(`${source} line ${index + 1}${label}: ${error.message}`);
      return;
    }
    records.push(record);
  });
  if (!records.length && !errors.length) errors.push(`${source} contains no JSON Lines records`);
  if (errors.length) throw new Error(errors.join('; '));
  return records;
}

function readCaseReport(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new UsageError(`Cannot read case report ${JSON.stringify(file)}: ${error.message}`);
  }
  return parseReportLines(text, file);
}

function readPairReport(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new UsageError(`Cannot read pair report ${JSON.stringify(file)}: ${error.message}`);
  }
  return parseComparisonLines(text, file);
}

function appendGithubOutput(file, entries) {
  if (!file) return;
  const text = Object.entries(entries)
    .map(([key, value]) => `${key}=${String(value ?? '').replace(/\r?\n/g, ' ')}`)
    .join('\n');
  appendFileSync(file, `${text}\n`);
}

function resolveCommit(reference) {
  if (typeof reference !== 'string' || !reference || reference.startsWith('-')) {
    throw new UsageError(`Invalid Git revision ${JSON.stringify(reference)}.`);
  }
  const result = spawnSync('git', ['rev-parse', '--verify', `${reference}^{commit}`], {
    cwd: root,
    encoding: 'utf8',
  });
  if (result.error) throw new UsageError(`Cannot run Git: ${result.error.message}`);
  if (result.status !== 0) throw new UsageError(`Cannot resolve Git revision ${JSON.stringify(reference)}.`);
  return result.stdout.trim();
}

function changedFiles(base, head) {
  const from = resolveCommit(base);
  const to = resolveCommit(head);
  const result = spawnSync('git', ['diff', '--name-only', '--no-renames', '--diff-filter=ACDMRTUXB', `${from}...${to}`], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw new UsageError(`Cannot run Git: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = sanitizeFailure(result.stderr.trim(), redactions) || `git exited ${result.status}`;
    throw new UsageError(`Cannot list changed files: ${detail}`);
  }
  return result.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function selectCommand(values) {
  const mode = values.mode ?? 'auto';
  const result = mode === 'auto'
    ? (() => {
      if (!values.base) throw new UsageError('--base is required for --mode auto.');
      return classifySelection(changedFiles(values.base, values.head ?? 'HEAD'), mode);
    })()
    : classifySelection([], mode);
  appendGithubOutput(values['github-output'], {
    selection: result.selection,
    reason: result.reason,
    matched_paths: result.matched.join(','),
  });
  console.log(`SELECTION ${result.selection}: ${result.reason}`);
}

function runCommand(command, { label, stdoutFile = null }) {
  const stdout = stdoutFile ? openSync(stdoutFile, 'w') : 'inherit';
  try {
    const result = spawnSync(command[0], command.slice(1), {
      cwd: root,
      stdio: ['ignore', stdout, 'inherit'],
      env: process.env,
    });
    if (result.error) throw new Error(`could not start ${label}: ${result.error.message}`);
    if (result.signal) throw new Error(`${label} ended on ${result.signal}`);
    if (result.status !== 0) throw new Error(`${label} exited ${result.status}`);
  } finally {
    if (stdoutFile) closeSync(stdout);
  }
}

function bestEffortRecords(file) {
  if (!file || !existsSync(file)) return [];
  const records = [];
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // A partial final line is expected when a command times out.
    }
  }
  return records;
}

const finalObservationFields = Object.freeze([
  'workflow_state', 'phase', 'recovery_outcome', 'transport_blocker', 'blocked',
  'rejected_attempt_outcome', 'scripted_retry_authorizations', 'admitted_verdicts',
  'review_rounds', 'correction_calls_reserved', 'mock_provider_calls',
  'incomplete_unverified', 'incomplete_passed', 'peer_verdicts_preserved',
  'first_turn_preserved',
]);

function caseFailureDetail(record) {
  const expected = Array.isArray(record.expected_outcome)
    ? record.expected_outcome.join(' or ')
    : record.expected_outcome ?? 'unknown';
  const final = (record.observations ?? []).find(observation => observation?.point === 'final') ?? {};
  const evidence = finalObservationFields
    .filter(key => final[key] !== undefined && final[key] !== null && typeof final[key] !== 'object')
    .map(key => `${key}=${final[key]}`)
    .join(', ');
  return `${record.case}: ${record.failure?.kind ?? 'failure'} (expected ${expected}, observed ${record.observed_outcome ?? 'none'}${evidence ? `; ${evidence}` : ''}): ${record.error ?? 'no detail'}`;
}

function failureSummaryLines({ selection, stage, problems, caseFile, pairFile, reruns }) {
  const caseFailures = bestEffortRecords(caseFile)
    .filter(record => record && typeof record.case === 'string' && record.passed === false)
    .map(caseFailureDetail);
  const pairFailures = bestEffortRecords(pairFile)
    .filter(record => record && typeof record.case === 'string' && record.passed === false)
    .map(record => {
      const fatal = (record.problems ?? []).filter(problem => problem.severity === 'fatal');
      const detail = fatal.length ? fatal.map(problem => `${problem.code}: ${problem.detail}`).join('; ') : record.status;
      return `${record.case}: ${detail}`;
    });
  const lines = [
    '# Simulation recovery check failed',
    '',
    `Selection: ${selection}`,
    `Stage: ${stage}`,
    '',
  ];
  if (problems.length) {
    lines.push('## Gate problems', '', ...problems.map(problem => `- ${sanitizeFailure(problem, redactions) ?? 'no detail'}`), '');
  }
  if (caseFailures.length) {
    lines.push('## Failed cases', '', ...caseFailures.map(item => `- ${sanitizeFailure(item, redactions) ?? 'no detail'}`), '');
  }
  if (pairFailures.length) {
    lines.push('## Failed pairs', '', ...pairFailures.map(item => `- ${sanitizeFailure(item, redactions) ?? 'no detail'}`), '');
  }
  lines.push('## Rerun', '', '```sh', ...reruns, '```', '');
  lines.push('Raw JSON Lines and sandbox state are intentionally not retained.', '');
  return lines;
}

function writeFailureSummary(options) {
  const text = failureSummaryLines(options).join('\n');
  writeFileSync(options.summaryFile, text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  return options.summaryFile;
}

function rerunLines(selection) {
  const extended = selection === 'extended';
  const selectionArgs = extended ? ' --extended' : '';
  return [
    'cargo build --locked',
    `node scripts/check-recovery.mjs${selectionArgs} --json > cases.jsonl`,
    'node scripts/check-recovery.mjs --validate-report cases.jsonl',
    `node scripts/compare-recovery.mjs --baseline . --candidate .${selectionArgs} --json > pairs.jsonl`,
    `node scripts/ci-recovery.mjs validate --selection ${selection} --case-report cases.jsonl --pair-report pairs.jsonl`,
    `node scripts/ci-recovery.mjs negative-controls --selection ${selection} --case-report cases.jsonl --pair-report pairs.jsonl`,
  ];
}

async function runSelection(selection, artifacts) {
  const expected = expectedCaseNames(selection);
  const selectionArgs = selection === 'extended' ? ['--extended'] : [];
  const caseFile = join(artifacts, 'cases.jsonl');
  const pairFile = join(artifacts, 'pairs.jsonl');
  const summaryFile = join(artifacts, 'failure-summary.md');
  mkdirSync(artifacts, { recursive: true });
  rmSync(summaryFile, { force: true });
  const reruns = rerunLines(selection);
  let stage = 'case report';
  try {
    runCommand([process.execPath, checkScript, ...selectionArgs, '--json'], { label: 'case report', stdoutFile: caseFile });
    stage = 'case report validation';
    runCommand([process.execPath, checkScript, '--validate-report', caseFile], { label: 'case report validation' });

    stage = 'case coverage';
    const caseRecords = readCaseReport(caseFile);
    const caseProblems = caseCoverageProblems(caseRecords, expected);
    if (caseProblems.length) throw new GateError(caseProblems, stage);

    stage = 'paired report';
    runCommand([process.execPath, compareScript, '--baseline', root, '--candidate', root, ...selectionArgs, '--json'], {
      label: 'paired report',
      stdoutFile: pairFile,
    });

    stage = 'paired coverage';
    const pairRecords = readPairReport(pairFile);
    const pairProblems = pairCoverageProblems(pairRecords, expected, { sameTarget: true });
    if (pairProblems.length) throw new GateError(pairProblems, stage);

    stage = 'negative controls';
    const controlProblems = negativeControlProblems(caseRecords, pairRecords, { selection });
    if (controlProblems.length) throw new GateError(controlProblems, stage);

    console.log(`PASS ${selection} selection: ${caseRecords.length} case records and ${pairRecords.length} same-target parity records validated`);
    console.log('PASS negative controls: invalid reports, false savings and missing cases were rejected');
    return 0;
  } catch (error) {
    const problems = error instanceof GateError ? error.problems : [sanitizeFailure(error.message, redactions) ?? 'gate failed'];
    const failedStage = error instanceof GateError ? error.stage : stage;
    const summary = writeFailureSummary({
      selection, stage: failedStage, problems, caseFile, pairFile, reruns, summaryFile,
    });
    console.error(`FAIL ${selection} selection at ${failedStage}: ${problems.join('; ')}`);
    console.error(`Failure summary: ${summary}`);
    return 1;
  }
}

function parse(argv, options) {
  try {
    return parseArgs({ args: argv, options });
  } catch (error) {
    throw new UsageError(error.message);
  }
}

function reportGate(values, { controls = false } = {}) {
  if (!values.selection) throw new UsageError(usage);
  if (!values['case-report'] || !values['pair-report']) throw new UsageError(usage);
  const expected = expectedCaseNames(values.selection);
  const caseRecords = readCaseReport(values['case-report']);
  const pairRecords = readPairReport(values['pair-report']);
  const problems = [
    ...caseCoverageProblems(caseRecords, expected),
    ...pairCoverageProblems(pairRecords, expected, { sameTarget: true }),
  ];
  if (controls) problems.push(...negativeControlProblems(caseRecords, pairRecords, { selection: values.selection }));
  if (problems.length) {
    for (const problem of problems) console.error(`FAIL ${problem}`);
    process.exitCode = 1;
    return;
  }
  console.log(`PASS ${values.selection} selection: ${caseRecords.length} case records and ${pairRecords.length} same-target parity records validated`);
  if (controls) console.log('PASS negative controls: invalid reports, false savings and missing cases were rejected');
}

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  const [command, ...rest] = args;
  if (command === 'select') {
    selectCommand(parse(rest, {
      mode: { type: 'string' },
      base: { type: 'string' },
      head: { type: 'string' },
      'github-output': { type: 'string' },
    }).values);
    return;
  }
  if (command === 'run') {
    const { values } = parse(rest, {
      selection: { type: 'string' },
      artifacts: { type: 'string' },
    });
    if (!values.selection || !values.artifacts) throw new UsageError(usage);
    process.exitCode = await runSelection(values.selection, values.artifacts);
    return;
  }
  if (command === 'validate' || command === 'negative-controls') {
    reportGate(parse(rest, {
      selection: { type: 'string' },
      'case-report': { type: 'string' },
      'pair-report': { type: 'string' },
    }).values, { controls: command === 'negative-controls' });
    return;
  }
  throw new UsageError(usage);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
