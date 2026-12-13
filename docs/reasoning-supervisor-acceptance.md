# Reasoning Supervisor Acceptance Evidence

The approved target has been revised for unmodified stock harnesses. This map
records **existing implementation evidence**, largely for the earlier custom
adapter protocol; it is not proof of the revised stock execution contract.
Provider-usage metering is explicitly excluded. Tests use local Git/coordinator
fixtures and fake adapters; they make no paid model calls.

The pending stock-interface cases are listed separately below. Current blockers
must be fixed in Tesselate, not by changing Freehand, fabricating startup
receipts, or claiming that prompt restrictions confine an unrestricted harness.

Run `bun omp/validate.ts` for the complete sequential gate. Individual smoke
scenarios use `bun omp/run-tests.ts <case>`; Rust authority tests live in
`src/coordination/supervision/tests.rs`.

| Scenario | Existing Executable Evidence | Boundary / Revised-Target Gap |
| --- | --- | --- |
| Planning-only restrictions conflict with implementation | `reasoning-phase`; `implementation_constraints_must_retire_global_planning_restrictions` | Exact human-approved phase preview required; no guessed precedence. |
| Faulty seed literal or fixture | `reasoning-fixture-repair`, `reasoning-fixture-ambiguity` | Accepted implementation and requirement stay unchanged; disputed intent waits for an exact human answer. This tests the controller flow, not model judgment quality. |
| Two reviews identify one defect | `reasoning` | One group retains both original finding IDs and reviewer attribution. |
| A is fixed while a new B is found | `reasoning-cross-round`, `reasoning-two-corrections` | Explicit scoped reviewer assessments and action/finding-specific probes; third brief omits resolved A. Restart is included. |
| Proposed product behavior needs human judgment | `reasoning-human`, `reasoning-fixture-ambiguity` | Attached Driver relays the answer; recommendation is not consent. |
| Question changes before response | `revised_question_preserves_history_and_rejects_old_answer`; `declining_and_superseded_previews_never_authorize_amendment` | Immutable successor/request identity and exact preview approval. |
| Guidance precedes a replacement worker | `queued_guidance_is_snapshotted_and_retains_its_hash`; `reasoning` | Existing snapshot/custom-protocol evidence only; actual next-invocation prompt plus model acknowledgment without a startup event still needs a dedicated test. |
| Live reader/injection is unavailable | `reasoning-final-only`, `reasoning-missing-ack`; capability inspection | These test the old receipt rules, not the revised queued/not-received flow. No dedicated current test establishes non-wedging guidance delivery without live injection. |
| An old attempt's stop remains queued | `instructions_are_attempt_scoped_and_acknowledgment_is_required` | It cannot silently carry forward into a replacement attempt; typed controls without an explicit attempt are rejected. |
| Two available review slots | `reasoning` | Distinct identities/checkouts, pinned candidate, observed overlap, global cap. |
| One available review slot | `reasoning-serial` | Reviews serialize without holding a parent worker slot; explicit capacity wait/status and queue time are checked. |
| Reviewer exceeds a budget | `reasoning-soft`, `reasoning-timeout`, `reasoning-crash-terminal-failure` | Incomplete, failed, unknown and timed-out work never become passes. No fabricated acknowledgment for a failed attempt. |
| Malformed, stale or unauthorized proposal | Authority schema/freshness tests; `reasoning-human` | Atomic rejection; scoped evidence and credential/Driver fences. |
| Crash after decision or reservation | `reasoning-crash-apply`, `reasoning-crash-reservation-commit`, `reasoning-crash-terminal-projection` | Reconstruct the same attempt/action instead of allocating a replacement or leaking capacity. |
| Liaison/controller disconnect | `reasoning-detached`, `reasoning-launcher-recovery`, crash scenarios | Public CLI receipts survive missing/stale record projections; repeated recovery launches no duplicate work. |
| Expected human gate | `reasoning-human`; `omp/tests/run-state.test.ts` | Pending questions are waiting states, not supervisor crashes. |
| Oversized or hostile artifact | `reasoning-retrieval`; `retrieval_is_scoped_id_only_bounded_and_replay_safe`; packet/schema tests | ID-only typed blobs, manifest scope, count/byte/time limits, no arbitrary path API. No claim of external-harness confinement. |
| Ready without required evidence | `stale_proposals_and_missing_validation_cannot_complete`; existing task/review/run gates | Exact delivered SHA, current specification, successful receipts and required independent reviews remain mandatory. |
| Specification changes around running work | `reasoning-phase`, `reasoning-adopt`, `reasoning-adopt-verification`; `amendment_cannot_discard_a_live_validation_projection` | Quiescence and fresh evidence required; original verification, run clock, limits and commits are retained. |
| Autonomous permitted success | `reasoning-happy-path` | One coder, no correction/escalation, passing exact-SHA validation, inert completed-run recovery. Fake capable adapter only. |

## Pending Stock-Harness Acceptance

Specification section 11.1 defines the revised pass conditions. No dedicated
stock-contract coverage is claimed here; existing custom-protocol fixtures cannot
be relabeled as passing them without corresponding implementation and assertions.

| Required Evidence | Status |
| --- | --- |
| Baseline runs without custom markers, startup events, or confinement protocol | Pending implementation and dedicated tests. |
| Exact prompt/attempt/specification plus model acknowledgment, without invented runtime certification | Pending implementation and dedicated tests. |
| Guidance appears in a later actual invocation prompt and is acknowledged there | Pending dedicated end-to-end prompt/delivery test. |
| Unsupported live injection does not wedge an otherwise eligible current result | Pending implementation and dedicated test. |
| Acceptance-changing instructions require approved amendment and fresh affected evidence | Existing amendment tests are relevant; stock-boundary combination pending. |
| Owned-process cancellation preserves dirty work/logs and records interruption, not a verdict | Existing deadline tests are relevant; dedicated cancellation/reconciliation test pending. |
| Active/unknown session cannot be resumed concurrently or overlap a replacement | Pending dedicated stock-session test. |
| Missing/mismatched model acknowledgment has bounded ineligible-result recovery | Existing missing-ack tests use the old contract; revised recovery coverage pending. |
| Unauthorized proposals fail without claiming harness confinement | Existing authority tests remain relevant; stock reasoning path pending. |
| Initial scope/budget prompts work without a live reminder; timeout remains incomplete | Existing role/deadline tests remain relevant; combined stock-contract test pending. |
| Routine scheduling avoids redundant model calls without skipping required gates | Pending dedicated call-count and completion-gate assertions. |

Role-prompt assertions and CLI-shaped fakes without custom protocol events belong
in the service-free gate. Actual installed-harness compatibility requires separate
integration evidence; any real model smoke run needs explicit authorization and
is not part of the deterministic gate. The simple coder/required-review/validation
baseline and controlled comparison are specified in section 12, not established
by the old fixture timings.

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

Stock Freehand/OMP do not implement the old repository adapter protocol for
confined reasoning and startup receipts. The current supervised paths still fail
closed on that protocol, but the approved target no longer requires it. Stock
execution and revised prompt/launch/model-ack acceptance are pending Tesselate
work, not external harness blockers. Fake protocol success does not establish
stock-harness support. Live control receipts are meaningful only for an actual
supported transport; no such transport is needed for next-invocation delivery.

Unknown process/receipt state remains blocked pending checked reconciliation;
recovery never guesses success or signals a bare reused PID. Editorial amendments
conservatively require fresh evidence rather than asserting semantic equivalence.
External notification transports and performance dashboards are not added; durable
milestones and status are available. The guide documents these boundaries.

These tests do not replace independent review of the final candidate. The direct
follow-up does not claim the stopped run's original reviewers accepted later fixes.
