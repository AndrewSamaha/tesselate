# Recovery and traceability specification

Status: W1-W7 implemented on `fix/recovery-timeout-handoff`.
Date: 2026-12-21
Source: the Bitwars acceleration retrospective
(`bitwars/docs/retrospectives/tesselate-acceleration-launch-2026-12-17.md`), which
records one run stopped or corrected by coordinator defects more than thirty times.

Related: [Product specification](spec.md), [shared contracts](contracts.md),
[Reasoning Supervisor](reasoning-supervisor-spec.md).

## Problem

A run can be stopped by the coordinator far more often than by the work. In the
source run, independent review found six real defects in the delivered code,
including a 2.25-unit overshoot that the coder's own passing tests missed, so the
scrutiny earned its cost. The stops that did not earn their cost were bookkeeping:
a response field nested one level too deep, a finding ID transcribed with one
character wrong, a missing footer, a stale reservation, a preview context four
hundred bytes over a ceiling, an incompatible cached summary.

Each of those was individually defensible. Together they produced a coordinator
that was harder to operate than the work it coordinated, and twenty coordinator
commits to make one feature run.

The underlying causes are narrow and fixable:

1. **Several components hold run state.** The coordinator ledger, the controller
   record, a launch receipt, heartbeats, and status files can disagree, and the
   operator must reconcile them by reading source and editing SQLite.
2. **Agents are asked for identifiers the coordinator already holds.** A coder was
   told to copy "the supplied correction action ID" that was never supplied; a
   reviewer retyped a UUID and changed one character.
3. **A formatting error costs a whole round.** A missing footer triggered a coder
   re-run; a nested field triggered a supervisor re-run.
4. **A plan change is indistinguishable from a requirements change.** Inserting a
   resolver was blocked because the amendment path also enforces the rule that a
   specification change cannot grant itself fresh attempts.
5. **Evidence is inlined and therefore size-bound.** Reviews were truncated because
   the supervisor's packet had a fixed ceiling, rather than referenced by artifact.
6. **"Nothing is running" is reported as "the driver owes a decision."** A run with
   no live process reports `needs-driver` regardless of whether any decision exists.

## Goals

Two measures decide whether this work succeeded:

- **No manual state edits.** No scenario in the acceptance matrix requires editing
  the coordinator database, deleting an intent file, or moving files aside.
- **One exploratory command.** One command answers, for any run: what is running,
  what last completed, what is blocked, who can unblock it, and how. A second
  command shows the path from request to candidate to evidence to decision.

## Design principles

**Record by default; block only for authority, duplication, or a false claim.** A
refused approval, a live-work conflict, an unauthorised publish, and a review
attributed to the wrong candidate must stop the run. A malformed field, a stale
summary, a size overage, or a missing declaration should produce feedback and a
bounded retry.

**One authority per fact.** The coordinator owns assignments, attempts, decisions,
and outcomes. Receipts and logs are evidence linked to an attempt. Heartbeats and
status files are views, never competing accounts.

**Never ask an agent for an identifier the coordinator holds.** Bind the context at
dispatch. Agent input names *what* it refers to in human terms; the coordinator
resolves the exact identity.

**Separate plan from policy from acceptance.** Adding a node, raising a time budget,
and changing acceptance criteria are three different operations with three different
audit records.

**Evidence is stored once and referenced.** Full text lives in an immutable,
hashed artifact. Decisions carry identifiers, verdicts, and short claims.

**Every stop names its remedy.** An error states the condition, the exact object
affected, and the supported next action. A person should never have to read source
to learn how to continue.

## Work items

### W1. Single-authority state and idempotent recovery

The coordinator becomes the only authority for what happened. An attempt's lifecycle
is `reserved → running → terminal`, and each transition requires evidence: a
reservation requires a validated dispatch context, a terminal transition requires a
receipt or an attributed driver decision.

- Validate intake completely before reserving anything. A rejected request creates
  no attempt, intent, or worker record.
- A failed launch releases its reservation in the same transaction that records the
  failure.
- One `resume` operation reconciles: it consumes a verified receipt, closes a
  pre-launch failure, or reports why execution is genuinely ambiguous. It does not
  require the operator to choose among `reconcile`, `repair`, and `resume`.
- Genuine ambiguity is narrow: a process whose identity cannot be established. Only
  that case waits for a window to expire or a person to decide.

Acceptance: a rejected intake leaves no trace that blocks a later start; a crash
after reservation but before spawn recovers without duplicate execution; a crash
after spawn with a receipt recovers from the receipt; none requires a database edit.

#### Pending setup intents

A supervised start writes a setup intent before `runs.create` because that intent
carries the idempotency key, base, and exact specification a crash needs to
recover. The intent must not become a trap when the coordinator rejects the
specification.

- A new supervised start validates the same deterministic intake limits before
  writing the intent: goal, acceptance, verification and total specification byte
  ceilings, the 1..100 requirement rule, and planning-only contradictions. The
  coordinator still validates the exact submitted specification at `runs.create`
  (after its idempotency replay check) and at supervision initialization, so the
  client mirror cannot weaken the rule.
- A rejected new start leaves no active intent, no run, and no idempotency
  record. Correcting the request and starting again is sufficient.
- A saved intent is settled by its idempotency identity:
  1. **No run created.** The coordinator's deterministic rejection proves no run
     exists. The request is archived under
     `$STATE_DIR/omp-runs/intents/rejected/` with the coordinator's exact error,
     and the active path is cleared. The message says no run was created.
  2. **Run linked, no recorded work.** A run created before initialization was
     rejected has no task, attempt, workspace, or supervision revision. A
     corrected start archives the rejected request, preserves the run ID,
     idempotency key, base, lineage, and budget, and initializes the same run
     with the corrected specification. The new revision source is
     `corrected-feature-start-request-replacing-rejected-intake:<digest>`.
  3. **Run linked with recorded work.** The specification is never replaced
     silently. The message preserves the run and directs the operator to
     `feature status`, then `resume` or an exact amendment.
  4. **Ambiguous.** A transport failure or an idempotency conflict that neither
     the saved nor the corrected request can settle leaves the intent in place.
     No replacement is attempted, so no second run can be created, and the error
     names the key and the exact retry.

Retrying a saved request replays the same key, so a lost create acknowledgement
still resolves to one run. Two concurrent starts race on the intent's exclusive
create: the loser is told another setup owns the repository. Rejected requests
are retained for audit; operators never move, delete, or edit intent files,
SQLite rows, or worker records. Reproduced by `cargo test --lib intake`,
`bun omp/tests/intake-validation.test.ts`,
`bun omp/tests/intake-recovery.test.ts`, and
`python3 freehand/smoke.py target/debug/tesselate`.

### W2. Bound context at dispatch

Each assignment carries its own context: run, task, candidate, correction, and the
finding or action identities it addresses.

- Coder input names the correction by its goal text, and the coordinator attaches
  the identifiers.
- Reviewer input lists prior findings as selectable entries with short descriptions;
  the reviewer names one by description or index, never by retyped UUID.
- When two corrections are plausible, the agent is asked to distinguish them; the
  coordinator does not silently pick one.
- A malformed response produces a bounded correction turn, not a replayed round.

Acceptance: a coder that omits a declaration is corrected in place; a reviewer that
names a finding by description is resolved without a UUID; no agent-visible prompt
contains an identifier the agent must transcribe.

### W3. Separate plan, policy, and acceptance changes

Three operations with distinct authority and audit records:

| Operation | Changes | Requires |
| --- | --- | --- |
| Plan edit | Graph nodes, dependencies, future assignments | Driver grant; no budget reset |
| Policy edit | Time budgets, quotas, retry allowances | Driver grant with stated ceilings |
| Acceptance edit | Goal, requirements, verification | Human approval, new specification revision |

- A plan edit never resets spent attempts and never satisfies a gate by itself.
- A resolver or any node declared without independent review is reported as
  **not independently reviewed**, never as passed.
- If a requested plan edit cannot be scheduled, that is reported before dispatch
  rather than silently substituted.

Acceptance: a driver inserts a resolver into a paused run without losing prior
findings, budgets, or exact-commit evidence; the insertion is attributed and
visible in the run timeline.

### W4. Evidence by reference

- Full review bodies, advisories, check logs, and diffs are immutable artifacts with
  stable identifiers and hashes.
- A decision packet carries candidate identity, verdicts, finding identifiers,
  severity, location, and one-line claims. Supporting prose is retrieved by
  identifier within explicit bounds.
- Retrieval counts are recorded so a slow assessment is legible.
- A person-facing summary distinguishes *test failed*, *test did not run*, and *test
  failed to demonstrate the claimed behavior*. A compile failure on the old commit
  is not evidence of the old behavior.

Acceptance: a five-reviewer round with twenty findings is fully assessable; no
evidence is truncated; every claim in a decision links to the artifact that supports
it.

### W5. One status, one attention signal

- `status` answers: running, last completed, blocked on what, who can unblock, how.
  It does not report "driver decision required" unless a decision is pending.
- A machine-readable event stream carries run identity, event sequence, and the
  transition that needs attention, so a driver can subscribe rather than poll.
- Every event is attributable and replayable.

Acceptance: a driver learns of a blocked run without sleeping or tailing logs; the
event sequence alone reconstructs the run's path from request to decision.

### W6. Preserve incomplete reviews across the hard cutoff

A reviewer may submit one bounded, explicit partial checkpoint while it works.
The prompt offers the format; the reviewer is never interrupted, and prose is
never inferred into a verdict.

- The marker is one `TESSELATE_PARTIAL` line with observations, unverified items
  and an optional summary. It is optional and capped at 4 KiB.
- If the attempt times out or is cancelled, the controller records the last
  valid marker as **incomplete**. No marker records **none provided**; an invalid
  marker records its reason. None of these becomes a vote, finding, resolution or
  pass, and none is submitted to the coordinator as a review.
- A replacement reviewer receives the prior incomplete observations as evidence
  to re-verify, plus an explicit statement that no partial was provided when
  that is the case. The replacement must still produce its own verdict.
- The partial and its attempt identity survive replacement, restart and replay;
  a late successful process after the cutoff is not accepted.

### W7. Preserve timed-out coder work before reuse

Before a timed-out coder checkout is reused or reset, the controller writes a
private salvage commit and a deterministic ref tied to the run, task, attempt,
attempt base and observed HEAD.

- Tracked, staged and permitted new files are included. Ignored files are
  excluded by Git policy; private, oversized, symlink, directory and unsafe paths
  are recorded as omitted. The inventory contains paths, sizes, hashes and
  allowed modes, never file contents.
- The checkout is not modified. A repeated capture verifies and returns the same
  checkpoint. If the ref, tree, bytes or checkout identity cannot be verified,
  the controller reports the blocker, leaves the checkout intact and refuses a
  replacement.
 - The Driver sees `salvaged_work` and each worker's salvage in status. The
   replacement coder receives the ref, exact inspect commands and an explicit
   restore command that requires the captured HEAD and clean target paths. The
   checked surface is `tesselate_feature_workflow` action `salvage` (inventory
   without `attempt_id`, restore with it and an attached Driver), and the
   equivalent Freehand `feature salvage`.
- A restore refuses a changed HEAD, a missing ref, an unknown path or conflicting
  worktree changes. Restoration leaves work uncommitted, so it is never counted
  as a submitted change. The original timeout outcome and hard deadline do not
  change.
- A timed-out coder task is preserved and released through checked operations
  before the authorized replacement is assigned. The repair grant is explicit;
  release and replacement do not launch a duplicate coder or reset spent attempts.

## Explicitly unchanged

These protections remain, and a redesign that weakens them is rejected:

- Server authority over outcomes; agents propose, the coordinator decides.
- Independent review attribution to an exact candidate; a pass means a specific
  reviewer passed specific commits.
- The distinction between passed, failed, not run, and waived, preserved in every
  summary and artifact.
- Human authority over acceptance, publication, and gate waivers.
- No silent truncation of evidence, and no claim that unverified work passed.

## Non-goals

- A graphical interface.
- Hosting models.
- Multi-host coordination.
- Replacing independent review with automated checks.
- Removing the packet or preview ceilings; they become less frequently hit rather
  than unbounded.

## Acceptance matrix

Each scenario runs end to end against a coordinator with no manual intervention.

| Scenario | Required outcome |
| --- | --- |
| Rejected start | No durable blocker; the corrected start succeeds immediately |
| Crash before spawn | Reservation released; no orphaned attempt; one `resume` recovers |
| Crash after spawn with receipt | Result consumed from the receipt; no duplicate execution |
| Malformed worker response | Bounded correction turn; no replayed round |
| Oversized review | Fully stored; assessable by reference; nothing truncated |
| Plan edit on a spent run | Resolver inserted; budgets and evidence preserved; marked not independently reviewed |
| Acceptance edit | New revision with human approval; prior evidence retained and labelled |
| Blocked status | Names the condition, the object, and the supported remedy |
| Attention signal | Driver notified without polling; event sequence replays the path |
| Reviewer cutoff | Explicit partial retained as incomplete, or none provided stated; never a vote; replacement re-verifies |
| Coder cutoff | Recoverable work checkpointed before release/reuse; inventory and restore path visible; WIP never submitted |
| Continuous accumulated run | One durable run ID carries the rejected intake, five Foundation rounds, timeout/stall/extension recovery, unchanged-SHA recheck, Movers durable restart and revision, and readiness; no reset, duplicate dispatch/vote or extra unsupported readiness |

## Implementation record

| Item | Behaviour now | Checked by |
| --- | --- | --- |
| W1 | `reserved → running` on observed launch only; `reconcile_attempt` settles from a terminal receipt, a failed-spawn receipt, or a reservation that never launched; `resume` reconciles every open attempt first and clears a failure a pre-launch reservation caused; a rejected intake is validated before its intent, archived when no run exists, and can correct a pristine linked run in place; goal, acceptance, and verification input distinguish missing, blank, wrong type, NUL, and oversized values with measured UTF-8 bytes, exact limits, and no echo of private text; the unfinished-run guard lists bounded goal summaries and the human-only `independent_work` attestation, and the Bitwars base guard explains the immutable-SHA docs pattern | six coordinator tests in `supervision/tests.rs`, `omp/tests/open-attempt-recovery.test.ts`, `omp/tests/intake-validation.test.ts`, `omp/tests/intake-guidance.test.ts`, `omp/tests/intake-recovery.test.ts`, `freehand/smoke.py` |
| W2 | reviewers cite prior findings by ref number and the controller binds identities; an unlisted ref gets one bounded clarification or stays unverified; a missing regression footer gets one correction turn | `omp/tests/finding-references.test.ts`, `omp/tests/review-retry-safety.test.ts` |
| W3 | a reshaped graph still passes review policy; a code node without reviewers is reported as not independently reviewed in its result and the completion summary | `omp/tests/plan-edit-authority.test.ts`, `omp/tests/review-exemption.test.ts` |
| W4 | the complete checkpoint input is measured (native tuple, supervisor envelope and prompt) and tiered into compact claims, immutable hash-verified artifacts and a grouped disposition ledger; the 32 KiB limit, retrieval limits and truncation fallback are preserved; an unrepresentable input names stage, object, measured size and remedy without opening a checkpoint | `omp/tests/finding-references.test.ts`, `omp/tests/review-size.test.ts`, `omp/tests/supervision-packet.test.ts`, `node scripts/check-recovery.mjs movers-checkpoint-overflow` |
| W5 | `idle` is distinct from `needs-driver`; status names condition, object, `unblocked_by`, remedies, and whether automatic recovery exists; the retrospective's reviewer-budget, packet-ceiling, reconciliation-blocked, credential, attachment, authority, duration, and intake stops are distinguishable, and a failed recovery cause survives in `failed_recovery` and the blocked remedy; `feature status` still reports a lapsed credential with its recovery path; the human `tesselate status` view names the condition, actor, and supported operation. Status also carries an authoritative `attention_cursor` captured before the snapshot, and `timeline.head`/`timeline.wait` provide a bounded, authenticated, run-scoped blocking read over the existing immutable event history. Event projections distinguish decisions, approvals, retries, stalls, exhaustion, stopped runs, completion, requests, candidates, evidence, and lifecycle; they name the blocked object, attributed actor, `unblocked_by`, remedies, and evidence links without copying payload evidence, questions, credentials, or logs. Duplicate delivery replays stable `event_id`/`sequence`, unknown cursors fail explicitly, and access is denied outside the attached Driver's run | `omp/tests/status-signal.test.ts`, `omp/tests/attention-stream.test.ts`, `omp/tests/intake-guidance.test.ts`, `omp/tests/credential-status.test.ts`, `omp/tests/run-state.test.ts`, `src/status.rs`, `src/coordination/application/tests.rs`, `freehand/smoke.py` |
| W6 | reviewer timeout/cancellation retains a valid explicit partial as incomplete, states none provided without one, never submits a vote, and passes the incomplete evidence to a replacement for re-verification | `omp/tests/timeout-handoff.test.ts`, `node scripts/check-recovery.mjs timeout-handoff` |
| W7 | a timed-out coder checkout is checkpointed into a private hash-verified ref and inventory before release/reuse; policy paths are omitted, failed capture leaves the checkout intact and blocks replacement, restore refuses mismatched HEAD or conflicts, and WIP is never submitted | `omp/tests/timeout-handoff.test.ts`, `node scripts/check-recovery.mjs timeout-handoff` |
| #45 | one continuous Bitwars-scale run keeps one run ID, history and budget ledger across the oversized rejection, Foundation history, timeout/stall/deadline recovery, scoped recheck, Movers 16-entry incident with a durable-admission restart, a real revision and readiness; the independent oracle, validation and fresh reviews name the delivered SHA, all 39 findings carry a disposition and basis, and a second resume is inert | `node scripts/check-recovery.mjs bitwars-scale`, `docs/bitwars-scale-run.md` |

Known limits for the continuous run: its Foundation/Movers history is
deterministic and synthetic; the controlled clock and the in-memory scoped-round
adoption are harness seams, not production operations; and the build-failure
rule is still checked by `probe-build-failure` rather than repeated as a second
correction cycle in the continuous trace. Other known limits: cursor rows and
event history are retained for the coordinator
database lifetime with no automatic pruning; a lost or replaced coordinator
database makes old cursors unknown, and resynchronization is an explicit status
read that intentionally does not replay the gap. Notifications are at-least-once,
so consumers deduplicate by `event_id`. The lightweight resume path does not
reconcile attempts.

## Open questions

1. Should attempt identity be derived from the dispatch context so that a duplicate
   dispatch is idempotent by construction, rather than detected after the fact?
2. How much of a decision packet should be inlined for a fast path, given that
   retrieval adds latency but removes size limits?
3. Should "not independently reviewed" be a terminal review outcome or a property
   recorded alongside an outcome?
