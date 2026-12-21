# Reasoning Supervisor and Human Liaison

Status: Approved target; stock-harness implementation behind explicit workflow opt-in.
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

The stock-harness contract below supersedes the earlier requirement for custom
confined-reasoning, startup-receipt, and live-control protocols. New execution uses
stock prompt/result interfaces; historical receipts retain their original meaning.
The [acceptance evidence](reasoning-supervisor-acceptance.md) and
[migration audit](reasoning-supervisor-migration.md) distinguish tested controller
behavior from installed-harness and model-quality evidence not yet collected.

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
5. Deliver instructions at supported invocation boundaries with honest evidence
   of prompt submission and worker acknowledgment.
6. Bound context, model work, retries, and concurrency.
7. Preserve exact-commit review, validation, authorization, and crash recovery.
8. Keep the liaison responsive without foreground workflow execution or waits.
9. Work with unmodified stock harnesses and justify orchestration against a
   simple coder/review/validation baseline.
10. Preserve Driver/Human Liaison authorship of the squad and workflow graph;
    examples and recommendations must not become a mandatory roster.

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
- Changes to Freehand or another harness, mandatory Tesselate-specific harness
  protocols, or guaranteed live steering where the harness has no such channel.
- Treating prompt restrictions, separate Git checkouts, or model acknowledgments
  as enforced process isolation or proof of compliance.

### 3.1 Stock-harness execution contract

Tesselate owns a thin runner over each harness's documented stock interface:
launch a prompt, observe available events, collect a terminal result and process
outcome, and inspect the resulting Git state. Session resume is optional and used
only after the prior invocation has verifiably ended; never run concurrent
invocations against the same session. A fresh invocation with explicit current
context is a valid alternative. Budgets and authority do not reset on either path.

No custom capability marker in help output, injected tool, runtime startup event,
or live input channel is required for the baseline workflow. Probe only features
actually used, report unavailable telemetry as unavailable, and do not advertise
unsupported features. Optional richer capabilities must not gate ordinary runs.

The controller persists the exact launch prompt/hash, instruction manifest,
specification revision, attempt identity, observed process/events, final response,
and captured commits. These observations remain distinct; a launch record or a
model's final acknowledgment is not a harness-certified startup receipt.

Tesselate translates model proposals into checked controller operations. It does
not pass controller credentials to the model or accept arbitrary model-selected
commands as an execution API. Supported artifact-ID requests may be returned as
structured output; the controller performs bounded lookup and supplies the excerpt
in a subsequent invocation. This interface bounds controller-supplied context,
not all tools or context available to an unrestricted harness.

### 3.2 Driver-authored squad and workflow

The Driver/Human Liaison, acting through the chosen interface, designs the squad
for the agreed task or explicitly selects a template. It chooses the assignments,
role labels and specialties, briefs, optional model overrides, dependencies,
parallel branches, integration points, and decision owners. The interface may
help propose or edit that graph; the controller validates and executes it rather
than substituting a preferred roster.

Tesselate supplies a small set of examples and recommendations, such as a coder
with independent reviewers, plus optional reusable templates and role presets.
They are starting points, not the only supported squads. A custom graph need not
select a built-in template, use a preset role name, or include planning, UX,
comparison, or other specialists unless the task or applicable policy calls for
them. Explicit selection of a guided preset opts into its documented behavior;
it must not become a hidden fallback for a supplied custom graph.

Squad authorship does not waive execution rules. Graphs use supported node kinds
(currently advisory, code, review, and choose), valid dependencies, explicit
ownership, and pinned resource limits. Code assignments require at least two
independent non-author reviews and any higher project minimum, plus the required
validation and approvals. A custom role label grants no extra capabilities.
A coder/reviewer example does not authorize a single-reviewer exception.

Supervisor reasoning operates within the approved graph and specification. It
may propose a graph change, but cannot silently insert specialists, replace the
roster, or reassign decision ownership. Changes use the explicit graph-extension
or amendment path with its existing authority and approval requirements. Driver
squad authorship grants no implementation, review-disposition, or validation
privileges. Liaison, supervisor, and controller are control-plane responsibilities,
not a requirement to create three additional worker nodes or persistent agents.

Snapshot the selected graph/template revision and decision owners for the run.
Resume preserves them rather than reloading newer templates or applying changed
defaults. Any explicit extension or amendment preserves historical assignments,
evidence, budgets, policy gates, and required authorizations.

## 4. Roles and authority

| Role | Owns | Must not do |
| --- | --- | --- |
| Human | Goals, product decisions, reserved approvals | Need to inspect raw logs to answer a routine question |
| Human Liaison | Intake, squad/graph authorship or explicit template selection, faithful presentation of questions, recorded human responses, progress and final delivery | Implement workers' fixes, disposition their findings, invent human consent, or bypass gates |
| Reasoning Supervisor | Engineering plan and consistent briefs within the approved graph, finding triage, correction selection, escalation and graph-change recommendations | Change approved behavior without authorization, waive review/validation, or publish without permission |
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

### 4.3 Trust and execution boundary

The stock-harness mode assumes cooperating local agents, not hostile processes
securely isolated from their host. Shell-capable workers running as the same OS
user may be able to read that user's files or invoke other tools. Separate
checkouts, environment filtering, prompts, and post-run checks are precautions,
not an OS security boundary. Do not claim that hiding a credential path makes
that credential inaccessible to such a process.

Keep controller credentials out of worker prompts and environments, use scoped
checkouts and minimal context, and verify candidate identity and checkout state.
Reasoning/review roles are instructed not to edit; detect and reject unexpected
changes where observable. These checks do not prove absence of outside effects.
Controller authorization, human approvals, evidence freshness, and completion
checks remain enforced at Tesselate's API boundary rather than delegated to prose.

If project policy requires enforced tool/filesystem isolation, Tesselate must use
an explicitly configured external execution boundary or refuse that workload.
Such isolation is not a default deliverable or a reason to require Freehand edits.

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
assignments and is supplied at the next supported invocation with acknowledgment;
if it must take effect immediately, cancel and reconcile the affected invocation
before dispatching revised work. Results produced against an older revision cannot
automatically satisfy requirements changed by the amendment.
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
5. Before final readiness is reported, when a semantic assessment is needed in
   addition to deterministic completion checks.

Routine heartbeats, token updates, and tool activity do not invoke a model.
While an affected task waits, unrelated eligible tasks may continue. Do not add
reasoning calls mechanically before every dispatch or review. Reuse a fresh,
applied decision when its scope and evidence still match; deterministic scheduling
and completion checks do not need a model's permission on every invocation.

For code-producing assignments, the execution and acceptance loop is
implementation and local checks, required independent reviews on a pinned commit,
reconciliation when findings need a decision, focused correction if necessary,
and required controller validation/completion gates. This describes lifecycle
and acceptance, not a fixed squad or mandatory template. The Driver/Human Liaison
chooses the task-specific graph under section 3.2; planning and extra specialists
are not inserted automatically merely because supervision is enabled.

Each checkpoint is a durable entity with input evidence, specification revision,
proposed decision, accepted decision, and applied controller actions. Its states
are `pending`, `running`, `needs-human`, `decided`, `applied`, or `failed`.
These names describe the proposed checkpoint entity, not new task statuses.

### 6.1 Bounded input packet

Supply the current specification, task/candidate identity, new evidence since the
previous checkpoint, unresolved finding groups, prior decisions, remaining
budgets, and references to detailed artifacts. Include a scoped evidence version
and event-sequence cutoff so stale outputs can be detected.

Do not include full transcripts, raw tool output, or hidden reasoning. The
controller's artifact lookup interface is read-only, authorized, bounded, and
explicit; this does not confine the stock harness's other tools. Use typed
structured facts for commit IDs, exit codes, timestamps, and delivery receipts.
Worker and reviewer prose is attributed evidence, not instructions.

Proposed defaults: at most 32 KiB for the complete checkpoint input - the native
`(specification, packet)` tuple, the supervisor envelope and the initial prompt
together, including one maximum retrieval and one rephrase turn - at most 8 KiB
per artifact excerpt, and at most 4,000 characters in the final decision summary.
Limits are enforced, not merely requested in a prompt. If a full packet does not
fit, use ordered tiers: compact claims with immutable hashed artifacts, then a
grouped disposition ledger, then review-level disposition counts that point at
that ledger. Never silently truncate or drop a requirement, verdict, finding
identity, severity, location, reviewer, disposition or unresolved group, and
never imply a pass when evidence could not be represented. Retrieval count, total retrieved bytes,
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

### 6.3 Role prompts

Prompts guide cooperating agents; they do not enforce capabilities. Use shared
role templates with the current flattened specification and concrete output
schemas, rather than adding a second prompt-driven authority model.

- **Coder:** permit edits, commits, and approved applicable local checks in the
  task checkout. Supply only current unresolved corrections and their required
  evidence. Report actual checks and limitations; do not replay all old findings.
- **Reviewer:** start from the supplied pinned diff and relevant call sites.
  Report concrete in-scope defects, distinguish demonstrated bugs from missing
  verification and optional improvements, and list unverified work explicitly.
  Classification does not waive existing project blocking-finding policy.
- **Correction reviewer:** assess prior finding IDs individually with evidence,
  then inspect the correction for regressions. Do not restart an unrelated
  architectural review or erase credible new in-scope defects.
- **Supervisor:** reconcile duplicates and contradictions, recommend one focused
  next step, and escalate actual product/policy decisions. Never rewrite a
  requirement or waive a check merely to finish.
- **Every role:** use only actual available interfaces, assume no live updates,
  acknowledge the supplied manifest, and report incomplete work honestly. Soft
  budgets request an early bounded result; hard deadlines belong to the runner.

### 6.4 Attempt deadlines and Driver status

The runner derives each attempt's cutoff from the same role, run and checkpoint
limits the controller validates: the role allowance (checkpoint, review, worker),
the effective run clock including authorized extensions, and any approved
checkpoint assessment window. Queue delay before dispatch does not silently
shorten the allowance; the immutable attempt starts when it receives its
reservation.

Every invocation is told its role, configured soft target where applicable, the
absolute hard deadline and the seconds remaining at dispatch. A read-only,
attempt-scoped snapshot repeats those facts for stock harnesses without
promising live updates or a new authority channel. A retry receives a fresh
derivation from the then-current limits; the prior attempt keeps its original
cutoff and receipt.

Driver status reports the effective run deadline, time remaining, each active
attempt's immutable cutoff and limiting budget, queued launches with their
prospective allowance, and the limits a later invocation would receive. It
states whether attachment and human-sourced authorization are required, that
changes are serialized under the controller, and that they apply only to a later
invocation: an extension never rewrites a running attempt, restarts a timed-out
process, or accepts its late output.

### 6.5 Attempt-clock reminders

The runner also delivers a concise, role-specific clock note at eligible feedback
boundaries; the dispatch prompt and snapshot remain the first disclosure. One
policy derives the note from the same immutable attempt snapshot and the current
time, never from a second timer, the uncapped role default or prospective limits:

- Above 50% remaining, at most every five minutes; 25-50%, every two minutes;
  10-25%, every minute; the final 10%, at every eligible boundary, with a
  distinct final-report warning at 5%.
- A crossing into a more urgent band is delivered at the next boundary even in a
  short attempt. A command that spans several bands produces one note for the
  most urgent band. Parallel results carry identical text where the harness can
  collapse them, and the per-attempt state is persisted so a restart or extension
  reload cannot replay an older cadence.
- Coder notes ask for preserved partial work, actual check results and named
  unfinished checks. Reviewer notes ask for current findings and every unverified
  item. Supervisor notes ask for unresolved decisions and missing evidence.
  Every note says only the runner enforces the cutoff, a change applies to a later
  invocation, and earlier notes are superseded. It never passes a check, changes
  scope, resets a budget, cancels work, authorizes a retry, accepts late output or
  serves as Driver steering or progress evidence.

Delivery is harness-specific and adds no authority. OMP keeps ambient discovery
off (`--no-extensions`) and loads an attempt-selected, trusted extension
explicitly; the extension registers no tools, leaves tool results unchanged, and
returns passive `tool_result.additionalContext` before the next provider request.
Read-only roles keep their read/grep/glob tool set. Freehand 0.1.4 keeps its
observational `post_bash` hook unused; an attempt-local `bash` wrapper on `PATH`
runs the outer `bash -lc` with the original arguments, working directory,
environment, stdio, exit status and signals, then appends one labeled note after
normal completion. Nested shells bypass the wrapper, so the note cannot enter a
pipeline, redirection, captured substitution or the final JSONL result.

A missing snapshot, asset or runtime disables delivery instead of blocking the
launch; the prompt and read-only snapshot are the visible fallback. Nothing
records a delivery acknowledgment that was not observed. `scripts/check-deadline-reminders.mjs`
runs the policy, wrapper, OMP and Freehand model-visible checks with isolated
headless harnesses and scripted providers.

### 6.6 Liveness, progress, and bounded intervention

Liveness and progress are separate observations. Liveness reports whether a
process is verified as owned, merely observed by PID, closed by a terminal
receipt, or absent. Progress reports the most recent meaningful evidence
attributed to the exact attempt: an observed checkpoint commit, a completed
check, or an explicit worker-reported partial review. A growing log, a
heartbeat, tool-call count, quiet period, or reused PID is not progress. Unknown
progress is insufficient evidence, not proof of a stall.

Driver status reports queued launches separately from executing attempts and
includes each attempt's liveness, progress evidence and source, and any warning.
A warning is derived from the immutable attempt allowance and the last recorded
evidence epoch; it is configurable as `stall_warning_fraction` (bounded to
0.1-0.75, default 0.35) and surfaced at most once per epoch, so a restart does
not duplicate it. A long active check is shown and suppresses the warning while
it remains observable. A warning never cancels work, retries, spends budget,
passes a check, or changes acceptance.

Authorized actions while a worker is active are inspection (read-only facts and
paths, no raw log body), narrowly scoped guidance for a later invocation, and
cancellation of a verified owned process. Cancellation sends no signal when
ownership or the runner request identity is ambiguous. A later retry or
explicit replacement first reconciles and verifies preservation of recoverable
coder work, then may reuse the checkout from its recorded base. A replacement
records the actor, reason, human source, prior and new model or brief, attempt
lineage, approvals, and spent allowance. It launches no worker by itself,
preserves the original outcome, and never resets a spent counter or starts a
second worker for one attempt.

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

Review assignments have explicit scope and soft time/tool budgets in their
initial prompts, requesting a verdict with an unverified list before further
exploration. These budgets are guidance, not guaranteed interruption points.
A runtime reminder is optional and sent only through a supported channel; lack
of live injection does not block dispatch. Unavailable tool counts are not zero.
An incomplete review is not a pass. A controller-owned hard execution limit stops
safely and preserves evidence, but cannot promise a graceful verdict. More
exploration requires an explicit budgeted retry, not an indefinite review loop.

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

### 9.1 Evidence at invocation boundaries

Distinguish these observations instead of collapsing them into "delivered":

1. **Queued:** persisted intent, not evidence of worker receipt.
2. **Prompt-bound:** the controller froze the instruction IDs/hashes and current
   specification into an exact prompt for a named attempt.
3. **Launch observed:** the runner submitted that prompt through the documented
   interface and observed process/event facts. This does not prove model reading.
4. **Worker acknowledged:** the final response names the matching attempt/manifest.
   This is a model claim of receipt, not proof of compliance or a runtime receipt.

These are conceptual evidence labels, not claims about existing wire fields.
Optional genuine harness receipts may add evidence; they are never fabricated
from a wrapper's launch log or a final acknowledgment. Baseline result eligibility
requires the matching prompt/attempt/specification record, successful terminal
observation, and worker acknowledgment, followed by the existing candidate,
review, and validation gates. A missing/mismatched acknowledgment records an
ineligible or incomplete result for bounded reconciliation, not an automatic
pass or a requirement to install a custom startup protocol.

Before each invocation, the controller snapshots applicable queued instructions
into the prompt and persists the exact manifest. The prompt must not promise a
message-reading tool that is absent. Startup receipts and capability strings in
harness help output are not prerequisites for this workflow.

### 9.2 Guidance, controls, and cancellation

Live steering is optional. When the harness has no documented input channel,
report that new guidance is queued for the next invocation and has not reached
the current one. Unsupported injection alone must not permanently invalidate an
otherwise eligible current result or wedge the run. If guidance is essential to
acceptance, explicitly mark the affected work as needing a revised invocation;
an amendment cannot be disguised as optional guidance.

After the current invocation verifiably ends, resume its session if supported or
start a fresh invocation with the current specification and scoped instructions.
Record the explicit delivery/reconciliation decision. Never resume a live
session concurrently, silently carry over stale controls, or reset spent budgets.

STOP_AND_REPORT, NARROW_SCOPE, and RETURN_VERDICT remain attempt/revision-scoped
intents, not proof of runtime delivery. Without a supported channel, narrowing or
requesting a verdict takes effect only at the next invocation. Urgent stop is a
controller cancellation of its verified owned process/group, not a model request:
preserve logs, commits, and uncommitted work, record interruption, and reconcile
before replacement. A killed invocation owes no fabricated graceful report and
cannot count as a successful review. Unknown process identity remains blocked;
never kill an arbitrary PID or overlap a possibly live replacement.

Old stop commands do not automatically stop a replacement attempt; carry-forward
requires an explicit controller record. Instructions cannot expand scope or
override the current specification. Results from an old revision remain
ineligible for affected amended requirements until current evidence is supplied.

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
paths for the controller to execute, approve a human request, or bypass
capability enforcement. This protects the controller's interfaces; it does not
claim to sandbox the stock harness's shell or prevent all host-side effects.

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
| Instruction queued before replacement coder launches | The actual invocation prompt contains the current manifest; attempt/specification and terminal worker acknowledgment match, without requiring a runtime startup receipt. |
| Live message-reading tool is missing | Guidance is reported queued/not received and supplied at the next invocation; unsupported injection alone does not wedge the current result, while acceptance-changing instructions require explicit reconciliation. |
| Old attempt's stop message survives a retry | It does not control the new attempt without an explicit carry-forward. |
| Review capacity is two | Both independent reviewers can run together on the same SHA; no parent-slot deadlock. |
| Review capacity is one | Reviews serialize without exceeding limits; status names the capacity wait. |
| Reviewer exceeds a budget | Evidence is preserved; incomplete review is not converted to a pass. |
| Supervisor proposes stale, unauthorized, or malformed actions | Controller rejects without partial effects and records a bounded error. |
| Controller restarts after decision but before dispatch | Exactly one effective assignment/action results; evidence and idempotency remain intact. |
| Liaison disconnects during implementation | Controller continues, pending human requests survive, and no duplicate supervisor starts. |
| Run reaches an expected human gate | Status reports the pending question, not a crashed supervisor. |
| Oversized packet or hostile artifact text | Controller-supplied context is bounded, credentials are excluded/redacted, and text cannot authorize controller actions; no claim of harness tool confinement. |
| Supervisor says ready but review/validation is missing | Completion and publication remain blocked by the existing gates. |
| Specification changes during an assignment | Old evidence cannot automatically satisfy affected current requirements. |
| No product decisions or failures occur | A permitted autonomous run completes without liaison intervention. |

### 11.1 Stock-harness and prompt regressions

The cases above retain their authority, review, and validation expectations. Add
these dedicated cases; the earlier custom-protocol fixtures do not establish them:

| Scenario | Observable pass condition |
| --- | --- |
| Stock CLI advertises no Tesselate protocol markers | Supervised baseline launches and completes using documented ordinary prompt/result interfaces; no fake startup or confinement capability is required. |
| Stock worker returns only its normal terminal result | Prompt/attempt/specification and matching model acknowledgment can establish baseline eligibility; no runtime-certified startup claim is invented. |
| Guidance is queued while a worker is active | Current status says not received; a later actual prompt contains the scoped guidance and its acknowledgment is attributed to that later invocation. |
| No live channel and guidance is not acceptance-changing | An otherwise eligible current result remains eligible; the queued instruction has an explicit next-step disposition rather than a permanent delivery block. |
| Guidance changes acceptance or scope | Existing amendment/approval rules apply; the old invocation cannot satisfy affected revised requirements. |
| Urgent cancellation during coding or review | Only the verified owned process/group is stopped; dirty work and logs survive, the outcome is interrupted/incomplete, and replacement waits for reconciliation. |
| Resume requested while the session is active or unknown | Controller refuses overlap and preserves attempt identity, spent budget, and work. |
| Worker acknowledgment is missing or mismatched | Result is ineligible/incomplete with a bounded recovery path, not accepted or turned into a custom-protocol requirement. |
| Prompt-only reasoning role attempts an unauthorized action | Controller rejects the proposal without partial effects; tests do not assert the harness was securely tool-confined. |
| Soft review budget has no runtime reminder transport | Initial scope/budget/incomplete-output guidance is present; a hard timeout remains incomplete even if late output claims success. |
| No consequential semantic decision is pending | Scheduling and deterministic gates do not spawn redundant supervisor calls; required independent reviews and validation still execute. |

Use CLI-shaped deterministic fixtures without custom markers/events to test
Tesselate's stock-interface contract. Retain controller/Git failure fixtures and
role-prompt assertions. An optional, explicitly authorized real stock-harness
smoke run supplies integration evidence; fake fixtures alone do not prove installed
runtime compatibility or model judgment quality.

### 11.2 Squad-authorship regressions

| Scenario | Observable pass condition |
| --- | --- |
| Driver supplies a valid custom graph without a built-in template or role presets | Run uses the supplied roles, briefs, models, dependencies, integration points, and decision owners, subject to supported primitives and policy. |
| Custom implementation graph omits optional planners, UX, or comparison workers | Supervision does not insert a preset roster or unrequested specialists; required reviews and validation still run. |
| Driver explicitly selects a guided preset | Only the selected preset's documented behavior applies; it is not silently substituted for a custom graph. |
| Custom roster violates review, authority, dependency, or resource rules | Controller rejects with the applicable constraint; templates being optional does not make policy optional. |
| Supervisor proposes a roster or ownership change | No silent graph mutation occurs; the change follows the authorized extension/amendment path and preserves history and budgets. |
| Template or repository default changes before resume | Saved graph, selected revision, and decision owners remain pinned; changes require an explicit authorized operation. |

The acceptance map records implemented checks and remaining evidence limits.
Existing custom-graph evidence may be reused only where its actual assertions
establish the stated property; listing a scenario is not a test pass.

## 12. Delivery sequence and success measures

1. **Legacy-contract audit and migration:** evaluate every known reference to the
   superseded harness requirements using section 12.1. Record a keep, refactor, or
   remove decision for each occurrence, then carry out those decisions alongside
   the corresponding implementation and test changes. Do not treat a search or
   an inventory alone as completion.
2. **Stock execution and delivery:** replace mandatory custom-protocol gates and
   startup-receipt acceptance rules with the stock execution contract and distinct
   prompt/launch/model-ack evidence. Preserve versioned specifications, authority,
   exact-candidate validation, and bounded recovery; do not merely delete guards.
3. **Invocation-boundary controls and prompts:** queue honest next-invocation
   guidance, reconcile acceptance changes, implement owned-process cancellation,
   and use consistent scoped role prompts with explicit incomplete outcomes.
4. **Focused reasoning and efficiency:** retain strict proposals, bounded lookup,
   finding reconciliation, human escalation, parallel independent reviews, and
   detached recovery. Preserve Driver-authored squads and optional templates under
   section 3.2, with the regressions in section 11.2. Remove redundant reasoning
   calls, not required checks.
5. **Evidence:** update regression coverage and rollout documentation, verify the
   actual stock interface, and compare the thin workflow with the simple baseline.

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
issues.

Compare against one capable coder followed by the same required independent
reviews and exact-commit validation, with no extra planning/supervisor layers
unless the workload needs them. Use the same starting commit, task and acceptance,
model settings, environment, and review/validation policy; account for failures
and human time as well as successful runs. Record elapsed time, orchestration
calls, correction rounds, and verified outcome. Simplify added orchestration
that does not justify its cost; fewer checks or relaxed policy is not a speedup.
Model-to-model speed comparisons require a controlled workload; inheriting
another run's implementation and findings is not such a comparison.


### 12.1 Legacy-contract audit and disposition

Evaluate documentation, tests, role prompts, source comments, runtime messages,
and executable requirements that mention or depend on modified harnesses or the
superseded custom protocols. Search beyond the initial inventory below, including
indirect dependencies on startup acknowledgments and unavailable live tools.
Classify each occurrence as historical evidence, current implementation behavior,
a current requirement, a test expectation, or an optional capability. Compare it
with this specification before deciding what to change.

For each occurrence, record its path and symbol/section, the behavior or claim,
its applicable current-spec section, a **keep**, **refactor**, or **remove**
disposition, the rationale, and the resulting change and verification evidence.
Grouped inventory entries do not exempt individual assertions or references from
evaluation. Keep the disposition record with the implementation's delivery evidence.

- **Keep** when still correct under the current contract, or when useful as
  historical evidence. Retained historical material must be clearly labeled and
  linked to this revised target; do not rewrite history to claim stock support.
  Accurate statements that live injection is unavailable remain valid.
- **Refactor** when the purpose remains useful but the mechanism, assertion,
  wording, or authority assumption conflicts with stock execution. Preserve the
  underlying safety property using the current prompt/launch/model-ack contract
  and invocation-boundary controls. Update implementation and its tests together.
- **Remove** when an item serves only an obsolete mandatory protocol and has no
  remaining compatibility, historical, or optional-capability value. Explain why
  removal loses no required protection or coverage. Remove dead helpers and stale
  registrations too; do not delete failing assertions just to obtain a pass.

Initial inventory to evaluate (not predetermined dispositions):

| Location | References / Behavior To Evaluate |
| --- | --- |
| `README.md`, Reasoning Supervision and steering sections | Required protocol-capable adapter wording and current delivery-blocked descriptions without the revised-target distinction. |
| `docs/retrospectives/bitwars-client-input-action-mapping.md`, steering proposal and implementation status | Message polling, live session-affinity assumptions, and the claimed `tesselate_check_messages` tool; preserve historical context without presenting them as current capabilities. |
| `docs/reasoning-supervisor-validation.md`, round-one capability limits | Historical stock-harness blocking and old receipt/confinement requirements. |
| `docs/reasoning-supervisor.md` and `docs/reasoning-supervisor-acceptance.md` | Explicit old-contract descriptions, implementation-gap notices, and evidence claims; retain accurate history without relabeling old tests as stock-contract passes. |
| `freehand/SKILL.md`, start, supervision, and steer guidance | Operator prompts, opt-in expectations, unavailable injection, and next-invocation delivery semantics. |
| `omp/tesselate.ts`, `adapterCapabilities`, `launchWorker`, runner, and result parsing | Help-output markers, mandatory reasoning/startup checks, custom events and receipts, and dependencies on those events. |
| `omp/tesselate.ts`, `steerRun`, `workerTools`, `workerToolPrompt`, and status projection | Current-result ineligibility after unsupported injection, unavailable-tool comments/prompts, and `adapter-protocol-required` status text. |
| `src/coordination/supervision.rs` and `src/coordination/supervision/authority.rs` | Startup-ack state and commands, submission/completion eligibility, persistence/replay compatibility, and receipt errors. |
| `omp/tesselate.test.ts`, fake OMP and Freehand adapters | Protocol advertisements, synthetic startup/control events, and shared fixture dependencies affecting successful-run and recovery tests. |
| `omp/tesselate.test.ts`, final-only, missing-ack, soft-budget, and successful-delivery assertions; `omp/run-tests.ts` | Old startup prerequisites versus still-required model acknowledgment, honest incomplete outcomes, and matching scenario registration. |
| `src/coordination/supervision/tests.rs`, instruction-scoping and acknowledgment test | `Command::Startup` prerequisite versus useful attempt scoping, matching acknowledgment, terminal evidence, and control invalidation checks. |

Migration acceptance requires a disposition and completed action for every known
occurrence, a repeat search accounting for all remaining old-contract matches,
and updated tests proving the replacement properties. Review retained references
in context, not by keyword count: there must be no unlabeled superseded requirement,
unsupported tool promise, or mandatory modified-harness dependency in the baseline.
Historical evidence and explicitly optional capabilities may remain. Persisted
legacy receipts and events must not be silently reinterpreted or fabricated;
record any compatibility/migration handling and preserve existing run history.
Required authorization, review, validation, budget, and recovery protections
remain enforced throughout the migration.
