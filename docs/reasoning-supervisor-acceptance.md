# Reasoning Supervisor Acceptance Evidence

The approved target uses unmodified stock harness interfaces. The fixtures below
exercise ordinary prompt/result processes without custom protocol markers or
startup events. They prove controller/Git behavior, not actual installed-harness
compatibility, model judgment quality, or secure harness confinement.
Provider-usage metering is explicitly excluded. No paid model calls are made.

The [migration audit](reasoning-supervisor-migration.md) records each evaluated
old-contract occurrence and its keep/refactor/remove disposition. Legacy startup
receipts remain historical evidence, not a requirement for new stock attempts.

Run `bun omp/validate.ts` for the complete sequential gate. Individual smoke
scenarios use `bun omp/run-tests.ts <case>`; Rust authority tests live in
`src/coordination/supervision/tests.rs`.

| Scenario | Executable Evidence | Boundary |
| --- | --- | --- |
| Planning-only restrictions conflict with implementation | `reasoning-phase`; `implementation_constraints_must_retire_global_planning_restrictions` | Exact human-approved phase preview required; no guessed precedence. |
| Faulty seed literal or fixture | `reasoning-fixture-repair`, `reasoning-fixture-ambiguity` | Accepted implementation and requirement stay unchanged; disputed intent waits for an exact human answer. This tests the controller flow, not model judgment quality. |
| Two reviews identify one defect | `reasoning` | One group retains both original finding IDs and reviewer attribution. |
| Run-level readiness supplies recorded verdicts without a lane | `omp/tests/readiness-reviews.test.ts`; every reasoning smoke supervisor now refuses missing review facts | Candidate-bound latest rounds, actual review IDs and distinct non-author passes; stale/wrong-repository rounds, missing/duplicate/author reviewers and unverified checks are refused. |
| Reassess a stopped readiness packet without repeating completed work | `reasoning-readiness-reassessment`; `driver_can_request_fresh_stop_assessment_without_erasing_history_or_refilling_attempts` | Reproduces the empty-packet stop and incidental failed gate, then refreshes a replacement through Driver repair; one remaining assessment, no repeated coder/reviewer/validation, unchanged historical packet/decision/receipt, and native completion passes. |
| Driver owns routine operational repair | `reasoning-driver-repair`; native Driver repair tests | Public CLI imports a retained legacy receipt, releases an arbitrary operational stop without another human preview, preserves the old execution, and reaches independent resolution plus final validation without extra coder or pre-fix test invocations. Replay is inert. Other roles/stale Drivers, tampered receipts, live/ambiguous work and exhausted retries are refused. |
| Driver credentials survive long runs | `driver_sessions_last_72_hours_and_renew_without_changing_identity`, `longer_driver_ttl_does_not_revive_expired_or_revoked_sessions` | 72-hour issuance/renewal; same actor/session; other roles stay 12 hours; expiration and revocation are not bypassed. |
| One regression plan covers two separate groups | `reasoning-shared-regression`, enhanced `reasoning-checkpoint-recovery` | One immutable full-plan before/after pair supports two separately assessed group resolutions, followed by exact-SHA integration validation; no extra coder or probe per group. |
| Controller exits after scoped receipt, before admission | `reasoning-shared-regression-crash` | Actual controller-process exit; retained receipt, deadline and attempt survive restart, evidence is admitted once, no duplicate test execution, and completion replay is inert. This is same-identity replay, not migration of older rejected probes. |
| Retained probe uses the old group-level identity | `reasoning-shared-regression-legacy` | Old controller coverage produces a real terminal receipt; the new controller refuses migration or replacement execution and preserves its probe record and spent coder attempts. |
| Shared evidence exists but one group lacks review assessment | `reasoning-shared-regression-partial` | Only the assessed group resolves; native resolution also refuses the other group and integration stays blocked. |
| Invalid plan-backed check evidence | `shared_plan_evidence_requires_entire_plan_coverage`, `validation_evidence_errors_identify_the_rejected_condition`, `shared_plan_registration_cannot_change_payload_or_claim_unknown_findings` | Coverage, command, revision, purpose, dirty/time/path/duplicate guards remain atomic; immutable payload and finding scope cannot be changed. |
| A is fixed while a new B is found | `reasoning-cross-round`, `reasoning-two-corrections` | Explicit scoped reviewer assessments and action/finding-specific probes; third brief omits resolved A. Restart is included. |
| Proposed product behavior needs human judgment | `reasoning-human`, `reasoning-fixture-ambiguity` | Attached Driver relays the answer; recommendation is not consent. |
| Question changes before response | `revised_question_preserves_history_and_rejects_old_answer`; `declining_and_superseded_previews_never_authorize_amendment` | Immutable successor/request identity and exact preview approval. |
| Guidance precedes a replacement worker | `stock-guidance`; Rust snapshot/scoping tests | The actual later coder prompt includes queued guidance and its own manifest is acknowledged; the earlier reviewer did not receive it. |
| Live reader/injection is unavailable | `stock-guidance`, `reasoning-final-only`, `reasoning-missing-ack` | Ordinary final results work without startup events; advisory guidance does not wedge current eligibility; model acknowledgment is still required. |
| An old attempt's stop remains queued | `instructions_are_attempt_scoped_and_acknowledgment_is_required` | It cannot silently carry forward into a replacement attempt; typed controls without an explicit attempt are rejected. |
| Two available review slots | `reasoning` | Distinct identities/checkouts, pinned candidate, observed overlap, global cap. |
| One available review slot | `reasoning-serial` | Reviews serialize without holding a parent worker slot; explicit capacity wait/status and queue time are checked. |
| Reviewer exceeds a budget | `reasoning-soft`, `reasoning-timeout`, `reasoning-crash-terminal-failure` | Incomplete, failed, unknown and timed-out work never become passes. No fabricated acknowledgment for a failed attempt. |
| Worker needs periodic time awareness | `reasoning-default-worker-deadline`; `omp/tests/deadline-reminder.test.ts`, `omp/tests/deadline-shim.test.ts`, `omp/tests/deadline-omp-headless.test.ts`, `omp/tests/deadline-freehand-headless.test.ts`; `node scripts/check-deadline-reminders.mjs` | The immutable attempt snapshot drives banded, role-specific notes at eligible boundaries: crossings fire in short attempts, missed bands coalesce, parallel text is stable, persisted state prevents stale replays, and the final 5% warns for a final report. OMP delivers passive `additionalContext` from an explicitly loaded no-tool extension while read-only roles keep their tools; stock Freehand 0.1.4 appends one labeled note after the outer `bash -lc`, preserving output, quoting, pipelines, redirection, nested shells, large output, exit status and signals, and never entering the final JSONL result. Missing assets/runtime fall back to the prompt and snapshot without a fabricated acknowledgment and without blocking dispatch. |
| Worker cannot tell its hard cutoff | `reasoning-default-worker-deadline`, `delegated-policy`, `omp/tests/attempt-deadline.test.ts`, `omp/tests/status-signal.test.ts`; `configured_role_ceilings_bound_attempts_and_authorized_reviewer_extension_applies_to_the_next_attempt` | Default review, earlier run/checkpoint deadlines, a queued launch, an authorized extension, restart, expiry and a retried label derive the same cutoff for prompt, attempt snapshot, runner and Driver status. A running or timed-out attempt keeps its original cutoff; queued work keeps its full allowance; attachment and human-sourced authorization are reported rather than assumed. Bounded fixtures use short delays, not wall-clock waits. |
| Malformed, stale or unauthorized proposal | Authority schema/freshness tests; `reasoning-human` | Atomic rejection; scoped evidence and credential/Driver fences. |
| Crash after decision or reservation | `reasoning-crash-apply`, `reasoning-crash-reservation-commit`, `reasoning-crash-terminal-projection` | Reconstruct the same attempt/action instead of allocating a replacement or leaking capacity. |
| Liaison/controller disconnect | `reasoning-detached`, `reasoning-launcher-recovery`, crash scenarios | Public CLI receipts survive missing/stale record projections; repeated recovery launches no duplicate work. |
| Malformed assessment after the original allowance is spent | `reasoning-resume-malformed-recovery`, `reasoning-resume-malformed-bound`; native counted-retry tests | One explicit resume recovers the hold/stops, retains a real invalid terminal response, grants one audited assessment without resetting counts, automatically retries once, then corrects/re-reviews and validates under unchanged task/review/run limits. |
| One-call operational recovery with default settings | `reasoning-resume-auto-recovery`; native default/hold/stale-evidence recovery tests | Reproduces a historical applied hold and two stops, then one attributed human resume recovers them, refreshes the review packet, preserves the failed finding, corrects/re-reviews and validates the final SHA without manual repair calls, another approval preview, or reset budgets. |
| Resume an answered global failure through fresh reasoning | `reasoning-resume-reconciliation`; `omp/tests/resume-checkpoints.test.ts` | Injected pre-coder failure, exact human hold, blocked bare retries, stale/wrong-scope answers rejected, later explicit followup answer, failed review, scoped correction, re-review and exact-SHA validation; original answers/clock/limits preserved and completed replay inert. |
| Several recovery gates remain blocking | `reasoning-resume-pending-checkpoints` | Answering one question does not clear another; no coder reservation or launch, native direct dispatch remains fenced, prior failure retained, and a retry cannot override an applied stop. |
| Expected human gate | `reasoning-human`; `omp/tests/run-state.test.ts` | Pending questions are waiting states, not supervisor crashes. |
| Oversized or hostile artifact | `reasoning-retrieval`; `retrieval_is_scoped_id_only_bounded_and_replay_safe`; packet/schema tests | ID-only typed blobs, manifest scope, count/byte/time limits, no arbitrary path API. No claim of external-harness confinement. |
| Ready without required evidence | `stale_proposals_and_missing_validation_cannot_complete`; existing task/review/run gates | Exact delivered SHA, current specification, successful receipts and required independent reviews remain mandatory. |
| Specification changes around running work | `reasoning-phase`, `reasoning-adopt`, `reasoning-adopt-verification`; `amendment_cannot_discard_a_live_validation_projection` | Quiescence and fresh evidence required; original verification, run clock, limits and commits are retained. |
| Autonomous permitted success | `reasoning-happy-path` | One coder, no correction/escalation, passing exact-SHA validation, inert completed-run recovery. Stock-shaped fake CLI only. |

## Stock-Harness Acceptance

Specification section 11.1 defines the pass conditions. These tests use revised
implementation and assertions, not relabeled custom-protocol success.

| Required Evidence | Executable Evidence / Limit |
| --- | --- |
| Baseline runs without custom markers, startup events, or confinement protocol | All revised reasoning fixtures; `reasoning-happy-path`, `reasoning-detached`, `reasoning-final-only`. |
| Exact prompt/attempt/specification plus model acknowledgment, without invented runtime certification | `stock_prompt_launch_and_model_ack_are_distinct_from_legacy_startup`; happy-path and crash-delivery assertions. |
| Guidance appears in a later actual invocation prompt and is acknowledged there | `stock-guidance` checks saved actual prompts, current-result eligibility, carry-forward event, and later acknowledgment. |
| Unsupported live injection does not wedge an otherwise eligible current result | `stock-guidance`; `stock_guidance_does_not_block_current_delivery_and_carry_forward_is_explicit`. |
| Acceptance-changing instructions require approved amendment and fresh affected evidence | `reasoning-phase`, `reasoning-adopt`, `reasoning-adopt-verification`; stale-preview and live-validation Rust tests. Guidance is advisory, not an amendment API. |
| Owned-process cancellation preserves dirty work/logs and records interruption, not a verdict | `stock-cancel` checks partial file, exact cancellation receipt, interrupted result, and no replacement without explicit retry. |
| Active/unknown session cannot overlap a replacement | `stock-unknown` removes a terminal receipt and checks repeated recovery cannot launch replacement. Runner uses fresh sessions only; session resume is not exposed. |
| Missing/mismatched model acknowledgment has bounded ineligible-result recovery | `reasoning-missing-ack` rejects then reuses committed work on a second attempt; `stock-mismatched-ack` rejects wrong manifest; hard two-attempt ledger limit remains. |
| Unauthorized proposals fail without claiming harness confinement | Existing authority schema/freshness/Driver tests now combined with ordinary CLI-shaped reasoning fixtures. No host-tool sandbox claim. |
| Initial scope/budget prompts work without a live reminder; timeout remains incomplete | `reasoning-soft` checks prompt and absence of fake control receipt; `reasoning-timeout` checks late zero-exit remains timed out and cannot relaunch. `reasoning-default-worker-deadline` checks role, soft target, hard deadline, remaining seconds and the read-only attempt snapshot in actual prompts, and that the snapshot agrees with the runner. |
| Routine scheduling avoids redundant model calls without skipping required gates | `reasoning-happy-path` asserts no before-review or all-pass reconciliation checkpoint; `reasoning` retains finding reconciliation and exact-commit gates. |

## Driver-Owned Squad Acceptance

`stock-squad` verifies the exact supplied custom graph, absence of unrequested
planning/UX/comparison roles, and graph preservation when repository defaults
change before a completed-run resume. Existing `workflow` covers custom branches,
combination, choice ownership, append-only batches and saved templates; parser
and project-policy checks still reject insufficient reviews. Authority schema and
amendment tests reject unauthorized changes; custom role labels grant no powers.
These are complementary assertions, not proof every graph topology or every
unfinished-run/default-change combination has a dedicated end-to-end test.

Role-prompt assertions and CLI-shaped fakes belong in the service-free gate.
Actual installed-harness compatibility requires separate integration evidence;
any real model smoke run needs explicit authorization. A controlled comparison
against the simple coder/required-review/validation baseline remains unmeasured;
removing redundant model calls is not a claim of a measured production speedup.

## Additional Recovery And Authority Regressions

- `reasoning-global-stop`: run-wide Stop blocks assignment, claim, reservation,
  delivery and fresh-controller launches, not merely completion.
- `reasoning-crash-validation-live`: the deadline-owning runner survives controller
  death, terminates validation at its original deadline, and prevents overlapping
  retries. Explicit retry remains bounded.
- `reasoning-crash-validation-reservation`: an expired pre-spawn intent records
  timeout without starting a child; repeated recovery does not charge/start work.
- `reasoning-review-policy`: a project requiring three reviewers keeps that
  requirement for finding resolution and final delivery evidence.
- `reasoning-alternative`, `reasoning-alternative-groups`: exact approved,
  attributed reproduction alternatives preserve the full validation command;
  decline/stale approval cannot resolve findings; multi-group approval applies
  atomically rather than invalidating itself after its first group.
- `reasoning-public-status`: public snapshots omit private controller projections
  and worker recovery credential references while preserving useful attempt facts.
- Git concurrency tests: separate managers serialize the same assignment/repository
  creation; contention is retryable and does not poison the durable intent. Explicit
  unlock prevents briefly inherited fork descriptors retaining a completed lock.
- MCP schema tests: scoped `resolved_findings` and incomplete `unverified` evidence
  are accepted through the public transport, not just direct CLI calls.

## Limits That Are Not Test Passes

The new baseline requires no custom adapter protocol or runtime startup event.
Ordinary fake CLI success does not establish actual installed-harness support.
Historical startup fields/events remain for compatibility only. Same-user shell
agents are not confined by prompts, hidden credential paths, or separate Git
checkouts. An enforced-isolation requirement needs a real external boundary.

Unknown process/receipt state remains blocked pending checked reconciliation;
recovery never guesses success or signals a bare reused PID. Editorial amendments
conservatively require fresh evidence rather than asserting semantic equivalence.
External notification transports and performance dashboards are not added; durable
milestones and status are available. The guide documents these boundaries.

These tests do not replace independent review of the final candidate. The direct
follow-up does not claim the stopped run's original reviewers accepted later fixes.
