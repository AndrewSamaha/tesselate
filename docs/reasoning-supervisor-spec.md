# Reasoning Supervisor and Human Liaison

Status: Approved target; initial implementation behind explicit workflow opt-in.
Implementation and remaining rollout boundaries: [usage guide](reasoning-supervisor.md).
Date: 2026-12-12
Related: [Product specification](spec.md), [shared contracts](contracts.md),
[ADR-0013: Driver role](adrs/0013-driver-as-first-class-role.md).

## 1. Purpose

Separate communicating with a person from managing an agent team. A person-facing
session should remain responsive while Tesselate independently plans work,
reconciles review findings, requests corrections, and validates the result.
It should involve the person when their judgment or approval is needed, not ask
them to diagnose worker logs or reconcile contradictory briefs.

The architecture has three distinct responsibilities:

```text
Human <-> Human Liaison <-> Reasoning Supervisor
                                  |
                           Workflow Controller
                                  |
                       Planners / Coders / Reviewers
```

These are responsibilities, not three necessarily long-lived model processes.
The liaison is normally the existing interactive session. Supervisor reasoning
is invoked at checkpoints. The controller is deterministic application code.

This proposal refines the supervisor described in the product specification.
It does not replace the coordinator, change server-side authorization into
prompt guidance, or weaken the independent-review gate.

## 2. Motivation and observed failures

The Bitwars Move-chaining implementation run
`19a16ac1-e051-4788-bbc4-49b80f49f37f` demonstrated the missing responsibilities:

- Implementation was appended to a planning run whose global constraints still
  prohibited edits and commits. Workers received both instructions.
- Seed assertions contained fixture/casing errors, but assignments required
  preserving them verbatim. Reviewers and coders could not settle the conflict.
- A task-scoped decision was persisted before the next coder started, but the
  Freehand subprocess did not expose the named message-reading tool. Persistence
  was mistaken for delivery.
- Reviewers ran serially. Across three implementation rounds, coding consumed
  about 59 minutes and six reviews about 274 minutes, approximately 333 minutes
  total. Increasing graph concurrency alone would not parallelize those reviews.
- Historical findings accumulated without an intervening reconciliation of
  duplicates, specification questions, and actual defects.
- A foreground command timeout interrupted supervision. Later, a normal human
  checkpoint was incorrectly reported as another supervisor failure.

Independent reviews found real defects and remain necessary. The goal is to
shorten and improve the correction loop, not remove checks until work passes.

## 3. Goals and non-goals

### Goals

1. Give the supervisor a current, internally consistent specification.
2. Resolve engineering questions within that specification without human relay.
3. Escalate product decisions and policy-governed approvals in concise packets.
4. Reconcile findings before dispatching another correction.
5. Deliver instructions durably with observable acknowledgment.
6. Bound context, model work, retries, and concurrency.
7. Preserve exact-commit review, validation, authorization, and crash recovery.
8. Keep the liaison responsive without foreground workflow execution or waits.

### Non-goals

- A model continuously reading every worker token or another agent's reasoning.
- A second source of task state alongside the coordinator database.
- Letting a supervisor change product requirements, remove acceptance checks,
  raise budgets, or approve publication merely to obtain a green result.
- Giving the liaison implementation credentials or the supervisor's credential.
- Automatic migration of an active legacy run into a new authority model.
- Provider token, cost, billing, or usage metering. This is explicitly out of
  scope; wall-time limits, tool-call guidance, retrieval bounds, and retry limits
  still apply.
- Native browser testing, new shared services, or project-specific test policy.
  Those remain matters of each run's approved verification plan.

## 4. Roles and authority

| Role | Owns | Must not do |
| --- | --- | --- |
| Human | Goals, product decisions, reserved approvals | Need to inspect raw logs to answer a routine question |
| Human Liaison | Intake, faithful presentation of questions, recorded human responses, progress and final delivery | Implement workers' fixes, disposition their findings, invent human consent, or bypass gates |
| Reasoning Supervisor | Engineering plan, consistent briefs, finding triage, correction selection, escalation recommendations | Change approved behavior without authorization, waive review/validation, or publish without permission |
| Workflow Controller | Scheduling, capability checks, leases, state transitions, message delivery, evidence identity, validation and recovery | Make semantic product decisions or accept model output as authorization |
| Coder | Implementation, regression tests, permitted local checks, commits | Redefine requirements or complete its own review gate |
| Reviewer | Independent assessment of a pinned candidate and its evidence | Edit the candidate, supply a missing human decision, or review its own work |

### 4.1 Existing Driver compatibility

"Human Liaison" is the user-facing name for the restricted Driver responsibility;
this does not require a new database role just to change terminology. Existing
attachments, expiry checks, stale-session recovery, and audit identity remain.
The liaison uses supported public commands, not a supervisor token.

Legacy `owner: driver` choices retain their current meaning. A new workflow must
explicitly identify which choices the supervisor may settle and which require a
human. Existing choices are not silently reassigned to a more autonomous actor.

The controller may enforce supervisor-approved operations under its service
identity, but must record the originating checkpoint, reasoning actor, decision,
and authorization. The model itself receives no controller credential. Capability
checks remain authoritative regardless of the role claimed in model output.

### 4.2 Decision boundary

The supervisor may choose implementation details, consolidate duplicate findings,
request narrower work, and approve a test-fixture repair when it preserves an
unambiguous accepted requirement. It must cite that requirement and the evidence
that the old fixture modeled it incorrectly.

It must escalate any change to player/user-visible behavior, acceptance criteria,
reserved verification requirements, or externally visible scope. A disputed
assertion is not automatically a fixture error. If intent is ambiguous, the
supervisor cannot settle it by rewriting the test.

Accepting or deferring findings is allowed only through existing project policy.
Without an explicit nonblocking-finding policy, existing blocking semantics stay.
A supervisor cannot turn a failed reviewer verdict into a pass or manufacture a
second independent review.

Budget increases, destructive recovery, provisioning, and publication keep their
existing approval requirements. No new run or assignment may be used to evade
an exhausted budget.

## 5. Authoritative specification and amendments

A run has an immutable history of specification revisions and one current
approved revision. Each revision contains:

- Run ID, revision ID/number, parent revision, and content hash.
- Goal and current execution phase: planning or implementation.
- Stable requirement IDs with observable acceptance criteria.
- Behavior decisions, scope/exclusions, repository constraints, and verification
  requirements, including any checks explicitly left unverified.
- Exact seed/plan/artifact references; no mutable branch name as the sole ref.
- Approval source, actor, timestamp, and the authorizing decision/event IDs.
- A change classification and the tasks/evidence affected by the amendment.

A worker receives a flattened current specification, not an accumulation of
incompatible instructions. Older revisions remain queryable as history, never
as competing current instructions.

Precedence is explicit: enforced project/security policy, current approved run
specification, supervisor assignment, then advisory evidence. Any unresolved
contradiction blocks dispatch rather than asking a worker to guess precedence.

### 5.1 Planning to implementation

Planning can prepare an implementation proposal but cannot authorize itself to
write code. A phase transition requires recorded implementation authorization
with its scope and checks. It retires planning-only restrictions in the new
revision; general safety and repository constraints remain.

Alternatively, a separate implementation run may reference the completed plan.
Its creation still requires appropriate authorization and must not disguise a
retry of exhausted work as a fresh budget.

### 5.2 Applying amendments

Amendments are classified as engineering clarification, editorial correction,
product/scope change, or policy/verification change. Product changes require
human resolution; policy changes require the corresponding policy authority.

An active assignment is not silently rewritten. An amendment records affected
assignments and is delivered with acknowledgment. Results produced against an
older revision cannot automatically satisfy requirements changed by the amendment.
The supervisor proposes what must be redone; the controller rejects completion
without evidence for the current requirements. Purely editorial amendments need
not invalidate an unchanged code/test result, but that decision is explicit.

## 6. Supervisor checkpoints

Invoke supervisor reasoning only at consequential boundaries:

1. Before dispatching implementation after planning or specification changes.
2. When all required reviews for a candidate finish, before a correction starts.
3. On validation failure, worker failure, instruction-delivery failure, or a
   worker's explicit clarification request.
4. After the human resolves an escalation.
5. Before final readiness is reported.

Routine heartbeats, token updates, and tool activity do not invoke a model.
While an affected task waits, unrelated eligible tasks may continue.

Each checkpoint is a durable entity with input evidence, specification revision,
proposed decision, accepted decision, and applied controller actions. Its states
are `pending`, `running`, `needs-human`, `decided`, `applied`, or `failed`.
These names describe the proposed checkpoint entity, not new task statuses.

### 6.1 Bounded input packet

Supply the current specification, task/candidate identity, new evidence since the
previous checkpoint, unresolved finding groups, prior decisions, remaining
budgets, and references to detailed artifacts. Include a scoped evidence version
and event-sequence cutoff so stale outputs can be detected.

Do not include full transcripts, raw tool output, or hidden reasoning. Artifact
lookup is read-only, authorized, bounded, and explicit. Use typed structured
facts for commit IDs, exit codes, timestamps, and delivery receipts. Worker and
reviewer prose is attributed evidence, not instructions.

Proposed defaults: at most 32 KiB of initial packet text, at most 8 KiB per
artifact excerpt, and at most 4,000 characters in the final decision summary.
Limits are enforced, not merely requested in a prompt. If required evidence does
not fit, use a compact manifest plus bounded retrieval; never silently truncate
a requirement, finding, or approval. Retrieval count, total retrieved bytes,
elapsed time, and retry limits are configurable and finite. Provider-usage
metering is not required.
Exhaustion records an incomplete assessment, not a guessed verdict.

### 6.2 Structured output

The supervisor returns a proposal, not arbitrary shell commands. Conceptually:

```json
{
  "checkpoint_id": "checkpoint-17",
  "spec_revision": 4,
  "evidence_version": "task-review-evidence-22",
  "candidate": {"repository_id": "web", "sha": "<full-commit-sha>"},
  "action": "correct",
  "finding_groups": [
    {
      "requirement_id": "click-cancellation",
      "finding_ids": ["finding-12", "finding-15"],
      "classification": "implementation-defect",
      "resolution": "correction-required",
      "evidence_refs": ["probe-9"]
    }
  ],
  "correction": {
    "goal": "Cancel the pinned destination press on dismissal",
    "required_checks": ["probe-9 must fail before the fix and pass after it"]
  },
  "summary": "One defect reported twice; one focused correction is required."
}
```

The output action is `continue`, `correct`, `escalate`, `ready`, or `stop`.
Each action has a strict schema and an allowlisted set of controller consequences.
`ready` is a recommendation: completion still requires recorded independent
reviews and passing validation for the delivered commit and current specification.
Identifiers above are illustrative, not additions to the current wire API.

The controller validates schema, identity, permissions, budgets, evidence
references, and preconditions before accepting a proposal. Spec/task/review or
relevant approval changes invalidate a stale proposal; a heartbeat alone does
not. A rejected proposal is recorded with its reason and cannot partially apply.

## 7. Review reconciliation and correction

For each review round, the supervisor must:

1. Compare findings against the current requirements and exact candidate.
2. Classify implementation defects, missing verification, specification
   ambiguity, environment/tooling failure, duplicates, and nonblocking suggestions.
3. Group duplicates without deleting original findings or reviewer attribution.
4. Link repeated findings to prior groups and their actual dispositions. Do not
   resend resolved historical findings as fresh instructions.
5. Escalate unresolved specification/policy questions before correction dispatch.
6. Produce a bounded correction brief: affected requirement IDs, code surfaces,
   reproduction/evidence, expected result, required checks, and explicit exclusions.

Fixed means evidence-backed resolution, not "sent back to the coder." A later
candidate and the required independent review establish that a behavioral defect
was fixed. Findings must not be marked satisfied merely to advance the scheduler.

Require a regression that fails before and passes after a reproducible behavioral
fix. If automation is infeasible, record the reproduction and the approved
verification alternative; do not require fabricated test evidence. Documentation
or fixture corrections need an explanation of the preserved requirement.

### 7.1 Review scheduling and budgets

Run independent reviewers concurrently when capacity permits. They use distinct
checkouts and identities, the same pinned SHA/specification, and no access to
each other's in-flight verdicts. Reviewer results are collected independently;
one rejection does not erase another review or authorize concurrent coding.

Use one controller-owned execution budget across coding, review, and supervisor
work. A code node waiting for review must not retain a worker slot that prevents
its reviewers from starting. Persisted task/assignment limits still apply; do not
raise the run's pinned concurrency implicitly. Serialize only when capacity or a
real dependency requires it.

Review assignments have explicit scope and soft time/tool budgets. At the soft
limit, request a verdict with an unverified list; an incomplete review is not a
pass. A hard execution limit stops safely and preserves evidence. More exploration
requires an explicit budgeted retry, not an indefinite review loop.

## 8. Human Liaison interaction

The liaison owns the conversation, not worker management. It may submit intake,
attach to a run, query status, relay recorded decisions, and perform explicitly
permitted control actions. It does not need worker logs to answer routine status
or the supervisor's credential to deliver a response.

A human decision packet contains:

- Stable request ID, revision, owner, run/task scope, and specification revision.
- One clear question and the requirement or policy that leaves it unresolved.
- Concrete choices and their behavioral/scope consequences.
- The supervisor's recommendation with evidence references.
- What is blocked and any configured expiration/escalation behavior.

Example:

> The click must send no destination when Move is armed after mouse-down.
> Should that original blank click still clear selection?
> Recommendation: preserve ordinary selection behavior.
> Choices: clear selection / keep selection.
> Impact: one acceptance assertion changes; submitted routes are unaffected.

The liaison can explain the packet and gather discussion, but must relay the
complete question/choices and preserve the distinction between a recommendation
and the person's answer. A resolution records the exact choice and human source.
If the person requests a new choice, prepare a revised request; do not coerce it
into an old option. Changed previews require renewed approval. Resolutions bind
the exact request revision and approval scope; stale or replayed answers cannot
authorize new work.

Progress reports distinguish running work, waiting for a human, budget exhaustion,
provider failure, unavailable telemetry, and an unexpected supervisor exit. A
normal checkpoint exit must never be labeled a crash solely because its process
is no longer alive. Final reports distinguish worker claims, independent review,
exact-commit validation, and unverified checks.

The controller runs detached from the interactive shell. Start/continue/resume
return a launch receipt and durable status/log references promptly; losing the
liaison does not kill supervision. No foreground `await`, sleep loop, or long
watch command is needed to keep a person-facing session alive. Status queries are
bounded snapshots; a streaming observer may run separately. Human requests and
milestone notifications persist for reconnection; notification failure does not
lose the request or duplicate its decision.

## 9. Durable instruction delivery

Distinguish `queued`, `delivered`, and `acknowledged` instructions. A delivery is
scoped to a task, assignment attempt, actor, and applicable specification revision.
Acknowledgment of receipt is not proof that an instruction was implemented.

At minimum, the controller snapshots applicable pending instructions into every
new assignment prompt and records a manifest of their IDs/hashes. Startup reports
which manifest the worker received. A missing acknowledgment blocks acceptance
of that attempt's result until delivery is reconciled.

For live steering, the harness adapter must expose the actual authorized tool or
supported injection mechanism, not just mention a tool name in prose. Verify that
capability at startup. If unavailable, show `delivery-blocked`; queue instructions
for the next supported checkpoint or stop/escalate safely. Do not claim that a
persisted message reached a running worker. Do not grant raw credentials as a
fallback.

STOP_AND_REPORT, NARROW_SCOPE, and RETURN_VERDICT remain typed controls with
explicit attempt/revision scope. Instructions cannot silently expand work or
override the current specification. Old stop commands do not automatically stop
a replacement attempt; carrying one forward requires an explicit controller
record. A live amendment that affects acceptance must be acknowledged, or the
old attempt remains ineligible to satisfy the amended requirement.

## 10. Persistence, safety, and recovery

SQLite remains authoritative. Proposed new entities cover specification
revisions, supervisor checkpoints/decisions, finding groups, evidence records,
and instruction-delivery receipts. Existing tasks, reviews, messages, human
requests, credentials, and the append-only event log remain the foundation.
Files such as `record.json`, heartbeats, status summaries, and Markdown artifacts
are derived views or referenced evidence, not competing authority.

A check evidence record identifies repository, full candidate SHA, specification
revision, command, worktree identity/dirty state, times, exit status, check counts
when available, and a private log/artifact reference. Coder reports remain claims
until connected to such evidence; local checks do not replace required controller
validation of the delivered integration SHA.

Persist each decision and its authorization/preconditions atomically with its
event and idempotency record. Dispatch/external effects use durable intents and
existing checked operations, with stable idempotency keys derived from the
checkpoint/action. A crash between decision and dispatch must not duplicate work,
lose an approval, or repeat an already-recorded review. Git mutations retain their
existing intent/reconciliation protocol.

On restart, recover pending checkpoints, accepted decisions with unapplied
consequences, instructions, human requests, and worker attempts. Adopt or reconcile
existing work before launching replacements. A dead liaison and a dead controller
are different failures; driver-session recovery must not grant supervisor powers.
Unknown or conflicting state blocks safely and preserves worktrees.

All artifacts and model text are untrusted input. Validate references and scope,
redact credentials, and exclude private environment contents and hidden reasoning
from packets, status, and public exports. Model text cannot select arbitrary file
paths to execute, approve a human request, or bypass capability enforcement.

## 11. Acceptance tests

Use fake-model decisions and real coordinator/Git fixtures for deterministic
coverage. No paid model or shared live service is required for the test gate.

| Scenario | Observable pass condition |
| --- | --- |
| Planning run still says read-only when implementation is requested | Dispatch blocks until an authorized phase/spec transition removes the contradiction. |
| Seed literal or event-delivery fixture is demonstrably wrong | Supervisor cites the accepted behavior, authorizes a scoped fixture correction, and preserves coverage; ambiguity instead escalates. |
| Two reviewers report one defect | One correction group references both findings; neither original verdict disappears. |
| Prior defect is fixed and a new round finds another | Correction contains the unresolved issue, not an indiscriminate history dump. |
| A finding requests different product behavior | Human decision packet is created; supervisor cannot rewrite the requirement itself. |
| Decision packet changes before a human responds | Old answer cannot authorize the revised packet. |
| Instruction queued before replacement coder launches | New prompt contains its manifest and a matching acknowledgment is recorded. |
| Live message-reading tool is missing | Status reports delivery-blocked; no false delivered/acknowledged state or accepted affected result. |
| Old attempt's stop message survives a retry | It does not control the new attempt without an explicit carry-forward. |
| Review capacity is two | Both independent reviewers can run together on the same SHA; no parent-slot deadlock. |
| Review capacity is one | Reviews serialize without exceeding limits; status names the capacity wait. |
| Reviewer exceeds a budget | Evidence is preserved; incomplete review is not converted to a pass. |
| Supervisor proposes stale, unauthorized, or malformed actions | Controller rejects without partial effects and records a bounded error. |
| Controller restarts after decision but before dispatch | Exactly one effective assignment/action results; evidence and idempotency remain intact. |
| Liaison disconnects during implementation | Controller continues, pending human requests survive, and no duplicate supervisor starts. |
| Run reaches an expected human gate | Status reports the pending question, not a crashed supervisor. |
| Oversized packet or hostile artifact text | Bounded retrieval or a reported blocker; no instruction override or secret leakage. |
| Supervisor says ready but review/validation is missing | Completion and publication remain blocked by the existing gates. |
| Specification changes during an assignment | Old evidence cannot automatically satisfy affected current requirements. |
| No product decisions or failures occur | A permitted autonomous run completes without liaison intervention. |

## 12. Delivery sequence and success measures

1. **Specification and delivery foundation:** versioned specifications, conflict
   checks, assignment manifests/acknowledgments, and accurate run-stop reasons.
2. **Reasoning checkpoints:** bounded packets, strict proposals, finding grouping,
   human escalations, and controller-enforced application/recovery.
3. **Execution efficiency:** bounded parallel reviews, review budgets, detached
   launch receipts, liaison notifications, and status views.

Roll out behind explicit workflow opt-in. Legacy runs retain their pinned
specification, choice owners, limits, and gates. Adoption of a paused run is an
explicit migration: preserve its history and commits, review conflicting
constraints, identify the new approved revision, and record authority to proceed.
No direct database/record-file edits or silent policy relaxation are a migration.

Measure checkpoint/model time, coding/review/queue time separately; review rounds,
duplicate/repeated findings, human escalations by cause, delivery acknowledgments,
retrieval/time/retry budgets, and correctness regressions. Provider-usage
metering is excluded from delivery and acceptance. Do not measure success merely
by fewer findings, more accepted work, or lower token use.

For a repeatable fixture workload, demonstrate that two independent reviews
actually overlap, contradictions are detected before workers start, approved
instructions are acknowledged, and subsequent corrections target only unresolved
issues. Model-to-model speed comparisons require a controlled workload; inheriting
another run's implementation and findings is not such a comparison.
