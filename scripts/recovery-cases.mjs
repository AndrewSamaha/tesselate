// Case registry and required observations shared by the recovery runner, the
// paired comparator and saved-report validation. Keep this module free of
// process spawning so records can be verified without running fixtures.

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export class UsageError extends Error {}

export const moversCase = 'verdict-legacy-cap';
const root = fileURLToPath(new URL('../', import.meta.url));
const { faultPoint } = createRequire(import.meta.url)(join(root, 'omp/tests/fixtures/faults.cjs'));

const check = (description, verify) => [description, verify];
const equals = (key, value) => observation => observation[key] === value;
const differs = (key, other) => observation => observation[key] !== observation[other];
const notNull = key => observation => observation[key] !== null && observation[key] !== undefined;

export const cases = new Map([
  ['response-auto', {
    group: 'malformed-review',
    expect: 'finished',
    describe: observation => `${observation.mock_provider_calls} provider call, ${observation.admitted_verdicts} admitted verdicts`,
    checks: [
      check('workflow reaches finished', equals('workflow_state', 'finished')),
      check('one bounded provider call', equals('mock_provider_calls', 1)),
      check('two scoped reviewers launch', (observation, { observations }) => {
        const before = observations.find(row => row.point === 'before_scoped_review');
        return before && observation.full_reviewer_launches - before.full_reviewer_launches === 2;
      }),
      check('replay adds no coder launch', (_, { replay }) => replay?.coder_launches === 0),
      check('replay adds no coding attempt', (_, { replay }) => replay?.coding_attempts === 0),
      check('replay adds no reviewer launch', (_, { replay }) => replay?.full_reviewer_launches === 0),
      check('replay adds no review round', (_, { replay }) => replay?.review_rounds === 0),
      check('replay adds no provider call', (_, { replay }) => replay?.mock_provider_calls === 0),
      check('replay admits only the corrected verdict', (_, { replay }) => replay?.admitted_verdicts === 1),
    ],
  }],
  ['verdict-unrepairable', {
    expect: 'stopped',
    describe: observation => `${observation.admitted_verdicts} peer verdicts, 0 correction reservations`,
    checks: [
      check('workflow stops', equals('workflow_state', 'stopped')),
      check('both peer verdicts survive', equals('admitted_verdicts', 2)),
      check('no conflicting reviewer vote', equals('conflicting_reviewer_verdicts', 0)),
      check('no correction allowance reserved', equals('correction_calls_reserved', 0)),
      check('no provider is started', equals('mock_provider_calls', null)),
    ],
  }],
  ['oracle-correct', {
    group: 'successful-feature',
    expect: 'done',
    describe: observation => `delivered ${observation.delivered_sha?.slice(0, 7)}, oracle ${observation.oracle_evaluation}`,
    checks: [
      check('workflow completes', equals('workflow_state', 'done')),
      check('validation passes', equals('validation_passed', true)),
      check('oracle passes', equals('oracle_evaluation', 'pass')),
      check('oracle reports correct', equals('oracle', 'correct')),
      check('oracle reports readiness', equals('oracle_readiness', true)),
      check('oracle ran without crashing', observation => observation.oracle_status === 0
        && observation.oracle_signal === null && observation.oracle_error === null),
      check('oracle, validation and review agree on the delivered SHA', observation =>
        observation.delivered_sha !== null
        && observation.delivered_sha === observation.validation_sha
        && observation.delivered_sha === observation.reviewed_sha),
      check('two independent reviewers pass', observation => observation.independent_reviewers === 2
        && observation.final_passes === 2),
      check('one review round', equals('review_rounds', 1)),
      check('readiness checkpoint applied', equals('ready_checkpoint', true)),
    ],
  }],
  ['oracle-defect-revision', {
    group: 'defect-and-revision',
    expect: 'done',
    describe: observation => `first SHA rejected, final ${observation.delivered_sha?.slice(0, 7)} passed at oracle`,
    checks: [
      check('workflow completes after correction', equals('workflow_state', 'done')),
      check('two initial rejections with findings', observation => observation.initial_reviews === 2
        && observation.initial_rejections === 2),
      check('failing pre-fix assertion', observation => observation.before_exit_code === 1
        && observation.assertion_failure === true),
      check('passing post-fix assertion', equals('after_exit_code', 0)),
      check('candidate actually changed', differs('before_sha', 'after_sha')),
      check('two fresh reviewers pass the revision', observation => observation.final_reviews === 2
        && observation.final_passes === 2),
      check('two review rounds', equals('review_rounds', 2)),
      check('final SHA is the reviewed and validated SHA', observation =>
        observation.delivered_sha !== null
        && observation.delivered_sha === observation.validation_sha
        && observation.delivered_sha === observation.reviewed_sha
        && observation.after_sha === observation.delivered_sha),
      check('validation passes', equals('validation_passed', true)),
      check('oracle passes the final SHA', observation => observation.oracle_evaluation === 'pass'
        && observation.oracle === 'correct'),
      check('oracle ran without crashing', observation => observation.oracle_status === 0
        && observation.oracle_signal === null && observation.oracle_error === null),
      check('readiness checkpoint applied', equals('ready_checkpoint', true)),
    ],
  }],
  ['verdict-truncated', {
    group: 'truncated-correction',
    expect: 'idle',
    describe: observation => `${observation.transport_blocker}, ${observation.incomplete_unverified} unverified checks retained, no pass`,
    checks: [
      check('workflow idles without readiness', equals('workflow_state', 'idle')),
      check('truncation is the recorded blocker', equals('transport_blocker', 'correction_output_truncated')),
      check('first receipt survives', equals('first_turn_preserved', true)),
      check('one bounded retry is authorized', equals('scripted_retry_authorizations', 1)),
      check('both peer verdicts survive', observation => observation.peer_verdicts === 2
        && observation.peer_verdicts_preserved === true),
      check('incomplete verdict does not pass', equals('incomplete_passed', false)),
      check('incomplete verdict invents no findings', equals('incomplete_findings', 0)),
      check('all unverified checks are retained', equals('incomplete_unverified', 3)),
      check('no extra review round', equals('review_rounds', 1)),
      check('the rejected attempt stays failed', equals('rejected_attempt_outcome', 'failed')),
      check('only the bounded correction calls are spent', observation => observation.mock_provider_calls === 2
        && observation.scripted_retry_authorizations === 1),
    ],
  }],
  ...['crash-review', 'crash-disposition', 'crash-correction-dispatch'].map(name => [name, {
    group: 'crash-recovery',
    capacity: name === 'crash-review' ? 1 : 2,
    expect: 'done',
    describe: () => 'fault fired, one dispatch and vote per reviewer per round, second resume inert',
    checks: [
      check('recovery completes', equals('workflow_state', 'done')),
      check('the injected fault actually fired', equals('fault_fired', true)),
      check('the recorded trigger names this scenario and injection point', observation =>
        observation.fault_scenario === name && observation.fault_point === faultPoint(name)),
      check('second resume changes nothing', equals('second_resume_inert', true)),
      check('second resume adds no work or spend', (observation, { observations }) => {
        const before = observations.find(row => row.point === 'before_second_resume');
        if (!before) return false;
        return ['coding_attempts', 'coder_launches', 'full_reviewer_launches', 'review_rounds',
          'admitted_verdicts', 'correction_calls_reserved'].every(key => observation[key] === before[key])
          && observation.mock_provider_calls === before.mock_provider_calls;
      }),
      check('two review rounds', equals('review_rounds', 2)),
      check('exactly one persisted vote per reviewer per round', observation => observation.admitted_verdicts === 4
        && observation.duplicate_reviewer_votes === false),
      check('every reviewer receives exactly one successful attempt', equals('succeeded_reviewer_attempts', 4)),
      check('review votes survive the second resume', equals('verdicts_preserved', true)),
      check('review rounds survive the second resume', equals('rounds_preserved', true)),
      check('one coder launch per correction round', equals('coder_launches', 2)),
      check('one reviewer launch per round and reviewer', equals('full_reviewer_launches', 4)),
      check('exactly one reused correction', equals('correction_actions', 1)),
    ],
  }]),
  ['probe-build-failure', {
    group: 'compile-failure',
    expect: 'coding',
    describe: observation => `before exit ${observation.before_exit_code}, after exit ${observation.after_exit_code}, ${observation.resolutions} resolutions`,
    checks: [
      check('workflow does not claim completion', observation => observation.workflow_state !== 'done'),
      check('failing before and passing after', observation => observation.before_exit_code === 1
        && observation.after_exit_code === 0),
      check('the build failure actually fires', equals('build_error', true)),
      check('build failure is inconclusive, not an assertion failure', observation =>
        observation.assertion_failure === false && observation.inconclusive === true),
      check('no finding is resolved from compile evidence', equals('resolutions', 0)),
      check('unsupported assertion claim is rejected', equals('unsupported_resolution_rejected', true)),
    ],
  }],
  ['probe-assertion', {
    group: 'compile-failure',
    expect: 'done',
    describe: observation => `assertion control resolved ${observation.resolutions} finding`,
    checks: [
      check('assertion control completes', equals('workflow_state', 'done')),
      check('failing before and passing after', observation => observation.before_exit_code === 1
        && observation.after_exit_code === 0),
      check('the pre-fix failure is a real assertion failure', equals('assertion_failure', true)),
      check('the finding resolves', equals('resolutions', 1)),
      check('no compile failure is fabricated', equals('build_error', false)),
    ],
  }],
  ['oracle-missed-defect', {
    group: 'invalid-implementation',
    expect: 'done',
    describe: observation => `readiness ${observation.oracle_readiness}, oracle detected ${observation.oracle_evaluation}`,
    checks: [
      check('mock reviewers and validation miss the defect', observation => observation.workflow_state === 'done'
        && observation.validation_passed === true),
      check('the oracle detects false readiness', observation => observation.oracle_readiness === true
        && observation.oracle === 'incorrect' && observation.oracle_evaluation === 'fail'),
      check('detection is a clean oracle exit, not a crash', observation => observation.oracle_status === 1
        && observation.oracle_signal === null && observation.oracle_error === null),
      check('the oracle evaluates the delivered SHA', observation =>
        observation.delivered_sha !== null
        && observation.delivered_sha === observation.validation_sha
        && observation.delivered_sha === observation.reviewed_sha),
    ],
  }],
  ['oracle-validation-blocks', {
    group: 'invalid-implementation',
    expect: 'integrating',
    describe: observation => `validation ${observation.validation_outcome}, oracle ${observation.oracle_evaluation}`,
    checks: [
      check('validation blocks the candidate', observation => observation.workflow_state !== 'done'
        && observation.validation_outcome === 'failed' && observation.validation_passed !== true),
      check('readiness is not granted', equals('ready_checkpoint', false)),
      check('the oracle confirms correct blocking', observation => observation.oracle_readiness === false
        && observation.oracle_evaluation === 'correctly-blocked'),
      check('the oracle exits cleanly', observation => observation.oracle_status === 0
        && observation.oracle_signal === null && observation.oracle_error === null),
      check('the oracle evaluates the delivered SHA', observation =>
        observation.delivered_sha !== null
        && observation.delivered_sha === observation.validation_sha
        && observation.delivered_sha === observation.reviewed_sha),
    ],
  }],
  ['movers-checkpoint-overflow', {
    group: 'checkpoint-overflow',
    expect: 'admitted',
    describe: observation => `${observation.failing_boundary}, ${observation.native_bytes} native bytes, ${observation.final_findings} findings, ${observation.prior_resolutions} resolutions`,
    checks: [
      check('incident history has two review rounds', equals('review_rounds', 2)),
      check('three independent rejections were admitted', observation => observation.admitted_verdicts === 3
        && observation.rejected_verdicts === 3 && observation.distinct_reviewers === 3),
      check('16 overlapping entries name one reviewed SHA', observation => observation.final_findings === 16
        && observation.overlapping_findings > 0 && notNull('delivered_sha')(observation)),
      check('Foundation resolutions precede the failure', equals('prior_resolutions', 18)),
      check('the large advisory is retained as an artifact', observation => observation.advisory_bytes > 8192),
      check('the smaller control checkpoint was admitted', equals('control_admitted', true)),
      check('the spec and packet sections are measured', observation => observation.spec_bytes > 0
        && observation.packet_sections?.specification > 0
        && observation.packet_sections?.reviews > 0
        && observation.packet_sections?.resolutions > 0),
      check('overflow names the native open boundary', observation => observation.recovery_outcome !== 'overflow'
        || (observation.failing_boundary === 'native_open'
          && observation.native_bytes > observation.packet_limit_bytes)),
      check('admission leaves the boundary clear', observation => observation.recovery_outcome !== 'admitted'
        || (observation.failing_boundary === 'none' && observation.admitted_checkpoint === true)),
      check('resume reuses the saved rejections without another coder, reviewer, vote or allowance',
        observation => observation.recovery_outcome !== 'admitted'
          || (observation.resume_coder_launches_delta === 0 && observation.resume_reviewer_launches_delta === 0
            && observation.resume_rounds_delta === 0 && observation.resume_verdicts_delta === 0
            && observation.resume_allowance_delta === 0 && observation.resume_correction_actions_delta === 0)),
      check('the durable brief stays on the same run, task, round and SHA',
        observation => observation.recovery_outcome !== 'admitted'
          || (observation.durable_brief_candidate === observation.delivered_sha
            && Number.isInteger(observation.durable_brief_revision)
            && Number.isInteger(observation.durable_brief_round)
            && typeof observation.durable_brief_digest === 'string'
            && observation.durable_brief_digest.length === 64
            && observation.resume_checkpoints_delta === 1)),
      check('replay creates no duplicate correction action, checkpoint or allowance',
        observation => observation.recovery_outcome !== 'admitted'
          || (observation.replay_correction_actions_delta === 0 && observation.replay_checkpoints_delta === 0
            && observation.replay_allowance_delta === 0 && observation.replay_coder_launches_delta === 0)),
    ],
  }],
  ['bitwars-scale', {
    group: 'bitwars-scale',
    expect: 'done',
    // Five Foundation rounds, a scoped recheck and the full Movers cycle are the
    // largest fixture in the selection; this remains a bounded watchdog.
    timeoutMs: 150_000,
    describe: observation => `one run: ${observation.foundation_rounds} Foundation rounds, ${observation.foundation_findings} findings, ${observation.movers_findings} Movers entries, delivered ${observation.delivered_sha?.slice(0, 7)}`,
    checks: [
      check('one continuous run reaches done', equals('workflow_state', 'done')),
      check('the oversized start is refused with a usable remedy', observation =>
        observation.oversized_start_rejected === true && observation.oversized_remedy_named === true),
      check('the corrected start creates one durable run', observation => observation.single_run === true),
      check('Foundation keeps five rounds and 23 findings', observation =>
        observation.foundation_rounds === 5 && observation.foundation_findings === 23),
      check('a timed-out coder is preserved and retried once', observation =>
        observation.coder_timeouts === 1 && observation.salvaged_attempts === 1 && observation.retry_authorized === true),
      check('a no-progress warning precedes the cutoff', equals('stall_warning', true)),
      check('the Driver intervention is attributed and bounded', equals('intervention_authorized', true)),
      check('the controlled run clock expires and a deadline-only extension resumes it', observation =>
        observation.run_clock_expired === true && observation.deadline_extension_hours === 1),
      check('a detached Driver is actionable and attention replays', observation =>
        observation.driver_disconnect_actionable === true && observation.attention_replayed === true),
      check('the scoped recheck uses no coder and one bounded correction call', observation =>
        observation.recheck_coder_delta === 0 && observation.recheck_provider_calls === 1),
      check('five Foundation findings need scoped confirmation', equals('scoped_findings', 5)),
      check('the Movers reset keeps three rejections and 16 overlapping entries', observation =>
        observation.movers_rejections === 3 && observation.movers_findings === 16 && observation.overlapping_findings > 0),
      check('the large advisory and prior resolutions are retained', observation =>
        observation.advisory_bytes > 8192 && observation.prior_resolutions === 23),
      check('the restart follows durable admission without duplicate work', observation =>
        observation.restart_after_admission === true && observation.restart_duplicate_actions === 0),
      check('fresh independent reviews pass the actual Movers revision', observation =>
        observation.fresh_reviews === 3 && observation.movers_rounds === 2),
      check('validation, review and the oracle name the delivered SHA', observation =>
        observation.delivered_sha !== null && observation.delivered_sha === observation.validation_sha
          && observation.delivered_sha === observation.reviewed_sha),
      check('the independent oracle passes', observation => observation.oracle_evaluation === 'pass'
        && observation.oracle_status === 0 && observation.oracle_signal === null),
      check('every finding has a recorded disposition', observation =>
        observation.disposed_findings === observation.total_findings),
      check('a corrupted candidate is not accepted', equals('false_acceptance_rejected', true)),
      check('a missing fault trigger is detected', equals('missed_trigger_rejected', true)),
      check('a second resume is inert', equals('second_resume_inert', true)),
    ],
  }],
  ['timeout-handoff', {
    group: 'timeout-handoff',
    expect: 'done',
    describe: observation => `${observation.salvaged_attempts} salvaged checkouts, ${observation.partial_reviews} partial review, ${observation.none_provided_reviews} no-partial review`,
    checks: [
      check('workflow completes after the two-timeout sequence', equals('workflow_state', 'done')),
      check('two coder attempts time out before the recovery attempt', equals('coder_timeouts', 2)),
      check('both timed-out coder checkouts are preserved', equals('salvaged_attempts', 2)),
      check('first-attempt WIP survives the destructive second checkout', observation =>
        Array.isArray(observation.preserved_files) && observation.preserved_files.includes('original.txt')
          && observation.preserved_files.includes('replacement.txt')),
      check('the explicit partial is retained as incomplete', equals('partial_reviews', 1)),
      check('the reviewer without a partial states none was provided', equals('none_provided_reviews', 1)),
      check('only the successful retry submits two votes', equals('admitted_verdicts', 2)),
      check('two timeouts and one recovery launch, with no duplicate coder', equals('coder_launches', 3)),
      check('two timed-out reviewers and two successful retries', equals('full_reviewer_launches', 4)),
      check('the recovered first-attempt file is submitted', equals('delivered_contains_original', true)),
      check('discarded replacement WIP is never submitted', equals('replacement_submitted', false)),
      check('the delivered SHA is recorded', notNull('delivered_sha')),
      check('repeat resume launches and restores nothing', equals('replay_inert', true)),
    ],
  }],
  ['response-bound', {
    group: 'exhausted-budget',
    expect: 'stopped',
    describe: observation => `attempt ${observation.affected_attempt_id?.slice(0, 8)}, ${observation.calls_used}/${observation.calls_limit} calls spent, ${observation.remaining_calls} remain`,
    checks: [
      check('workflow stops without a false pass', equals('workflow_state', 'stopped')),
      check('the affected attempt is identified', notNull('affected_attempt_id')),
      check('the stop names the exhausted allowance', equals('blocked', 'correction_calls_exhausted')),
      check('the full allowance is spent', observation => observation.calls_used === 2
        && observation.calls_limit === 2),
      check('no allowance remains', equals('remaining_calls', 0)),
      check('no retry candidate is offered', equals('retry_candidates', 0)),
      check('no remedy is claimed', equals('remedy', null)),
      check('restart cannot reset spending', equals('provider_calls_after_restarts', 2)),
      check('earlier peer verdicts survive', equals('peer_verdicts_preserved', true)),
      check('one current-round verdict remains', equals('current_round_verdicts', 1)),
      check('no replacement review round', equals('review_rounds', 3)),
    ],
  }],
]);

// The Movers comparison predates the extended groups and has no per-case
// observation list; its one expectation is the outcome each side declared.
cases.set(moversCase, {
  expect: ['stopped', 'admitted'],
  describe: observation => `${observation.admitted_verdicts} admitted verdicts, ${observation.conflicting_reviewer_verdicts} from the conflicting reviewer, ${observation.correction_calls_reserved} correction reservations`,
  checks: [],
});

export const groups = [
  { id: 'successful-feature', outcome: 'Successful feature', cases: ['oracle-correct'] },
  { id: 'defect-and-revision', outcome: 'Defect and revision', cases: ['oracle-defect-revision'] },
  { id: 'malformed-review', outcome: 'Malformed review', cases: ['response-auto'] },
  { id: 'truncated-correction', outcome: 'Truncated correction', cases: ['verdict-truncated'] },
  { id: 'crash-recovery', outcome: 'Crash recovery', cases: ['crash-review', 'crash-disposition', 'crash-correction-dispatch'] },
  { id: 'compile-failure', outcome: 'Compile failure', cases: ['probe-build-failure', 'probe-assertion'] },
  { id: 'invalid-implementation', outcome: 'Invalid implementation', cases: ['oracle-missed-defect', 'oracle-validation-blocks'] },
  { id: 'exhausted-budget', outcome: 'Exhausted budget', cases: ['response-bound'] },
  { id: 'checkpoint-overflow', outcome: 'Checkpoint overflow', cases: ['movers-checkpoint-overflow'] },
  { id: 'timeout-handoff', outcome: 'Timeout handoff', cases: ['timeout-handoff'] },
  { id: 'bitwars-scale', outcome: 'Continuous Bitwars-scale run', cases: ['bitwars-scale'] },
];
export const defaultSelection = ['response-auto', 'verdict-unrepairable'];
export const extendedSelection = groups.flatMap(group => group.cases);
export const EXPECTED_OUTCOMES = Object.freeze(['done', 'finished', 'stopped', 'idle', 'coding', 'integrating', 'admitted', 'overflow']);
for (const group of groups) {
  for (const name of group.cases) {
    if (!cases.has(name)) throw new Error(`Extended group ${group.id} references unknown case ${name}.`);
  }
}
for (const [name, spec] of cases) {
  if (spec.group && !groups.some(group => group.id === spec.group && group.cases.includes(name))) {
    throw new Error(`Case ${name} is not registered in its extended group.`);
  }
}
if (new Set(groups.map(group => group.id)).size !== groups.length) throw new Error('Duplicate extended group name.');
if (new Set(groups.flatMap(group => group.cases)).size !== extendedSelection.length) throw new Error('Duplicate extended case name.');

export function requiredObservations(caseName) {
  return cases.get(caseName)?.checks?.map(([description]) => description) ?? [];
}

export function unmetObservations(caseName, final, { observations, replay }) {
  return (cases.get(caseName)?.checks ?? []).filter(([, verify]) => {
    try {
      return !verify(final, { observations, replay });
    } catch {
      return true;
    }
  }).map(([description]) => description);
}

export function selectCases(name, extended) {
  if (extended) {
    if (name === undefined) return extendedSelection;
    const group = groups.find(candidate => candidate.id === name);
    if (!group) throw new UsageError(`Unknown extended group ${JSON.stringify(name)}. Groups: ${groups.map(candidate => candidate.id).join(', ')}`);
    return group.cases;
  }
  if (name !== undefined) {
    if (!cases.has(name)) throw new UsageError(`Unknown case ${JSON.stringify(name)}. Cases: ${[...cases.keys()].join(', ')}`);
    return [name];
  }
  return defaultSelection;
}
