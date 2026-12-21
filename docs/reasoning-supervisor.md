# Opt-in reasoning supervision

The approved target is [reasoning-supervisor-spec.md](reasoning-supervisor-spec.md).
Supervision remains explicitly opt-in. Legacy runs keep their choice owners,
limits, commits, review history, and existing execution path unless explicitly
adopted. Provider token/cost/billing/usage metering is **out of scope**, not a
pending deliverable. Existing provider-limit errors and credential protections
are unchanged.

## Stock-Harness Contract

Supervision uses **unmodified stock harness interfaces**: launch a prompt,
observe available events/process outcome, and collect a final result. No Freehand
changes, custom help-output markers, confined-reasoning protocol, runtime startup
event, or live injection channel are prerequisites. Deterministic fixtures use
ordinary CLI-shaped fake OMP and Freehand processes, not paid model calls; they
do not establish installed-runtime compatibility or model judgment quality.

The Driver/Human Liaison designs the squad or explicitly selects a template.
Templates and review-role presets are optional starting points, not mandatory
rosters. The controller preserves the submitted graph, supported node kinds,
review-policy minimums, decision owners, limits, and exact-SHA validation. It does
not insert optional planners, UX workers, or comparison agents into custom graphs.

| Concern | Stock Behavior | Evidence / Limit |
| --- | --- | --- |
| Reasoning | Ordinary prompt and structured proposal; controller validates scope, schema, authority, freshness and budgets | Prompt restrictions are not tool confinement. |
| Assignment instructions | Freeze prompt/manifest/specification/attempt, observe launch, then require the matching model acknowledgment and successful terminal result | Prompt and launch are controller observations; acknowledgment is a model claim, not runtime certification or compliance. |
| Later guidance | Queue NARROW_SCOPE or RETURN_VERDICT for a later invocation through an explicit carry-forward record | Current worker has not received it; advisory guidance does not invalidate current output. Acceptance changes still require an approved amendment. |
| Urgent stop | STOP_AND_REPORT requests cancellation through the owning runner's attempt-scoped file | Runner stops its owned child group and records interruption; no graceful verdict is promised. Unknown ownership remains blocked. |
| Review budgets | Initial prompt requests a bounded verdict and explicit unverified items; runner enforces hard deadline | No live reminder is invented. Timeout/incomplete is not a pass. |
| Recovery | Reconcile exact terminal receipts and preserve work before a bounded replacement invocation | No concurrent session resume; current implementation uses fresh sessions, not live resume/injection. |
| Legacy evidence | Retain old startup fields/events and receipt interpretation for historical attempts | Never translate an old startup receipt into new prompt/launch evidence or silently backfill a missing receipt. |

Same-user shell agents are cooperating local processes, not securely isolated
from host files. Keep credentials out of prompts/environments and check read-only
checkout state, but do not claim those precautions create a sandbox. A workload
requiring enforced isolation needs an explicitly configured external boundary or
must be refused. No controller credential is given to the model.

The [migration audit](reasoning-supervisor-migration.md) records keep/refactor/remove
dispositions. Real stock-harness smoke execution and a controlled model-workload
comparison require separate authorization and evidence; they are not claimed by
the service-free tests.

## Start And Observe

Add this fragment to the approved graph start request:

```json
{
  "supervision": {
    "enabled": true,
    "phase": "implementation",
    "max_checkpoint_seconds": 120,
    "max_review_seconds": 1200,
    "max_worker_seconds": 7200,
    "review_soft_seconds": 600
  }
}
```

This supplements goal, acceptance criteria, constraints, explicit base, graph,
and validation command. Wall deadlines are finite (1..7200 seconds). Checkpoint
assessment retries and failed worker labels are bounded to two attempts. Run
start time, task attempts, review rounds, and concurrency remain pinned. A
resume, amendment, or adoption never replenishes them. Continuation of existing
work must resume/adopt its existing run; `predecessor_run_id` cannot create a
fresh continuation budget. With unfinished unrelated work in the repository,
a new supervised intake requires a real human's `independent_work: true`
declaration. An identical goal/acceptance cannot use that flag to obtain a fresh
budget.

Opted-in Freehand `start`, `continue`, and `resume` detach. The private receipt
links to its run and eventual waiting/error/terminal observation; a separate
spawn receipt preserves the parent's observation without overwriting the child.
Launch is not acceptance or completion. Status is a bounded snapshot, not a
foreground await/watch loop. The inherited OS lock excludes duplicate driving
controllers. Questions, previews, actions, checks and milestone identities survive
liaison disconnection in SQLite. Private controller projections also live in
SQLite; missing or stale `record.json` views are reconstructed on load. Driver
and CLI snapshots do not expose those private worker credential references. Expected human gates remain waiting states
when heartbeats expire.

If the controller exits after saving a successful coder or reviewer result but
before admitting it to the execution ledger, resume verifies the same attempt's
terminal receipt, output digest, prompt delivery and acknowledgment before
admitting it. This does not launch a replacement or admit a new review verdict.
A missing or changed receipt does not count.

New supervised worker reservations record that a separate coordinator command
must commit the launch before the bridge starts a process. Resume may close a
reservation before that step and continue the assignment within its existing
budget. The closed attempt remains in history, and a delayed launch request for
it is refused. After the launch is committed, a missing receipt is ambiguous
and does not authorize a replacement. Older reservations without this marker
keep the existing recovery rules.

## Finding Verification Basis

For a completed supervised run, detailed `feature status` derives
`finding_verification` from the recorded disposition events, current submitted
commits, review rounds and reviewer submissions of tasks contributing to the
delivered commit. Each finding keeps its disposition, reason and recording actor.
It is `independently_reviewed` only when the required number of distinct
non-author reviewers explicitly assessed that finding in passing reviews on the
exact current commit, after the disposition was recorded. Accepted exceptions
remain accepted. A missing or ambiguous disposition, incomplete or older review,
missing event, or insufficient reviewer count is `not_independently_verified`;
that does not imply that someone inspected it or that it is wrong.

New completion summaries give counts; detailed status gives the individual
findings and event and round references. If the evidence cannot be read, status
and the summary say it is unavailable rather than inventing a basis. The report
is limited to 100 tasks, 1,000 findings, and 10 pages of 100 records per queried
history; if a limit is reached, inspect the original evidence instead. Older completion
summaries may not have a captured report; detailed status derives it
from the retained history. This is a reporting view, not a new completion gate,
and it does not alter findings, dispositions or review verdicts.

## Correction Briefs At Dispatch

For supervised coding, the current dispatch checkpoint and applicable applied
correction actions are the sources of the brief. A fresh clarification and
remaining findings are rendered together. Resolved groups and clarifications
from an older dispatch are not reused. The controller pins the digest of the
rendered brief against the task's specification revision, round, candidate and
checkpoint in SQLite before reserving the coder. On restart it reconstructs and
checks that brief. A mismatch stops dispatch and identifies the checkpoint; it
does not authorize a replacement coder. The regular prompt record still retains
the actual launched prompt and the normal manifest checks still apply.

Do not append text to a cached `record.json` brief or edit the controller
projection. An edited cache is not an approval and may be discarded. Use the
recorded approval and amendment flows for changes to the approved work.

## Installing A Local Bridge

The installers embed their bridge assets at compile time. For the binary in the
checkout's default `target/debug` or `target/release`, installation compares the
embedded files against that checkout before modifying the installed bridge or
skill. A mismatch names the asset and refuses installation; touch that asset and
run `cargo build` (or `cargo build --release`) before retrying. This catches an
asset edit whose preserved timestamp prevented Cargo from rebuilding.

A copied or packaged binary, a custom target directory, or a checkout no longer
present at its original build path is not treated as a local checkout build. Its
embedded assets remain self-contained and are not compared to arbitrary sources.
For a custom target directory, rebuild and verify the installed assets explicitly.
The offline reproduction uses disposable state and builds a fresh binary:
`python3 scripts/test-stale-install.py`.

## Advisory Handoff And Bounded Retrieval

Checkpoint packets include the scoped prerequisite summaries as worker evidence,
not authorization, alongside their immutable artifact manifest. The supervisor
can decide from the summary when sufficient and request specific missing details
instead of rereading a whole advisory by default.

Each fresh supervisor invocation receives checkpoint-scoped retrieval coverage
and all excerpts not yet compacted. A retrieval response may include a
`carry_forward` string of at most 4,000 characters, preserving cumulative facts,
artifact/range citations, unresolved questions, and uncertainty. Those notes are
stored with the checkpoint evidence version and the number of earlier reads they
summarize; subsequent excerpts remain verbatim. Notes are untrusted model claims,
never new instructions or approval. Older responses without notes retain all
prior excerpts while the packet fits.

The combined prompt remains capped at 32 KiB. Retrieval count, byte, time,
authorization, and immutable-attempt limits are unchanged. A repeated exact range
fails the assessment as no progress rather than spending the remaining budget
in a loop. A valid retrieval response is a successful intermediate protocol step,
not a decision, review pass, or completed assessment. Exhaustion and stale or
denied evidence still fail closed.

### Bounded Repair Of An Exhausted Task Budget

The supervised repair prompt offers only choices the controller can actually
honor. "Try one more round" records the person's exact answer as a typed
`attempt_budget_grants` entry naming the task, the retry mode, and the limits
that were pinned when they answered. Within 30 minutes, `tasks.repair` accepts
that grant once: it reopens the task without resetting spent attempts, raises
only enough retry/round room for one assignment, and leaves review, validation,
quorum, and specification gates unchanged. Dispatching that later round may
reuse the correction authority the grant named even though the task revision
has moved beyond the normal dispatch window; the exception is spent on that
dispatch, so a stale or reused grant cannot reopen another round. Without a
matching unexpired grant, supervised repair is refused rather than silently
changing pinned limits. Attempt history and the original receipts stay intact.

## Dispatching An Applied Correction

A reviews-complete assessment already supplies the semantic correction. The next
before-implementation checkpoint still obtains fresh task-round authorization;
it does not regroup those findings or create another correction action.

For the current specification, task, repository, candidate and finding IDs, the
controller verifies the exact proposal against its applied reviews-complete
checkpoint. It lists the applied action IDs and their original finding IDs in
`applied_corrections`, leaves `unresolved_groups` empty, and marks the packet
`dispatch_only`. Full goals and checks remain in the authoritative action ledger;
the bounded packet does not duplicate uncapped correction prose. Prior-decision
history is likewise reduced to IDs, reasons, actions and summaries bounded at 500
characters; neither reference changes an action's authority. The prompt
and coordinator both require continue, escalate, or stop with no finding groups.
The original action IDs, checks and unresolved groups still reach the coder;
resolved groups are not reissued.

Missing/stale authority takes the normal assessment path. Pending, failed,
human-waiting, stopped or unapplied run/task checkpoints prevent this reuse.
Coordinator task-round freshness and dispatch guards remain authoritative. This
changes neither independent review, regression obligations, validation, retries,
nor immutable deadlines. Existing failed production checkpoints are not silently
repaired; checked recovery remains separate from installing this fix.

## Exact Amendments And Explicit Adoption

Attach the actual liaison Driver with `feature attach`. `feature amend` accepts
`mode: "preview"`, a complete `specification`, a classification, and optionally
an append-only `batch`. Specification fields are `goal`, `phase`, `requirements`
(stable `id` and `acceptance`), `constraints`, `verification`, `scope`, and exact
`references`. A planning-to-implementation transition uses classification
`implementation_authorization`; retire only explicitly approved global planning
restrictions. Advisory/reviewer read-only rules remain.

The returned full immutable preview contains its ID/hash, proposed current
specification, exact graph/base/results, reconciliation consequences, retained
coordinator evidence, original start time and pinned limits. Show the complete
preview, not just its recommendation, to the person. Relay their actual outcome:

```json
{
  "run_id": "<full-run-UUID>",
  "preview_id": "<preview-UUID>",
  "preview_hash": "<exact-presented-hash>",
  "approve": true,
  "human_source": "The person explicitly authorized this complete preview."
}
```

Submit that through `feature resolve`, then call `feature amend` with
`mode: "apply"`, `preview_id` and `preview_hash`. A decline cannot authorize
application. Changed graph/results/evidence or a superseded preview requires
renewed approval. Application rechecks freshness inside transaction fences;
replay of an already applied current intent does not create another action or
event. Old untyped question answers cannot authorize an amendment.

`feature adopt` uses the same preview/resolve/apply flow on the **same** legacy
run. Supported adoption requires an unfinished explicit graph, quiescent and
reconciled workers/Git state, an active unexpired run and remaining attempt and
review budgets. Unknown launches, active coder assignments, exhausted budgets,
and unsupported run forms block rather than infer history. No limits or clocks
are reset; choice owners and original commits/results remain in preview/history.
Current affected tasks are conservatively reopened for a new budgeted attempt,
fresh independent reviews and validation; dependent result projections are
invalidated. No historical receipt is fabricated. Editorial changes currently
use this conservative recheck too, rather than automatic evidence reuse.

Policy/verification changes and budget-changing repair are not authorized by an
ordinary product preview. The existing approved verification command is retained.
The supervised repair path refuses resets/increases; separate policy authority
is required, not a model recommendation or a new run ID.

## Scoped Reproduction Alternatives

If automation is genuinely infeasible, `feature amend` with `mode: "preview"`
can present an `alternative` instead of a specification change. It names the
correction `action_id`, complete scoped `finding_ids`, exact later `candidate`,
`reproduction`, `infeasible_reason`, `before_observation`, `after_observation`,
and recorded review/check `evidence_refs`. The controller returns the immutable
request ID/hash and concrete approval/decline question.

The attached Driver relays the person's exact `preview_id`, `preview_hash`,
`approve`, and `human_source` through `feature resolve`. `feature amend` with
`mode: "apply"` consumes that approved alternative; resume can reconcile an
already approved alternative idempotently. Changing evidence requires renewed
approval. A rejection never authorizes it. All covered groups resolve together,
with explicit independent reviewer assessments still required. This operation
cannot change acceptance, verification policy, budgets, graph or the original
full validation command, and is not a generic policy-waiver mechanism.

## Human Questions

Reasoning escalations persist the full question, concrete choices,
recommendation, rationale, blocked scope, checkpoint/request revision,
specification revision and scoped evidence version. Show all of it. Only the
attached Driver can relay an answer using `feature resolve` with
`checkpoint_id`, `spec_revision`, `evidence_version`, exact `choice` and faithful
`human_source`. A recommendation, silence or a model's answer is not consent.

If the person wants another option, `feature question` takes `run_id`, the pending
`checkpoint_id`, a full revised `question` object (same fields as an escalation),
and `human_source`. It creates an immutable successor request and preserves the
old one as superseded. An old response cannot answer the new question. Resolve
records the answer without driving; resume the same run for fresh reasoning.
Liaison permissions do not include task/review/evidence mutations or completion.

### Delegated Policy And Budgets

The attached Driver may record a human-sourced authorization grant and use it
for delegated policy changes: extending the run clock, raising review or worker
durations, lowering review quorum within an explicit floor, increasing the
per-worker attempt allowance, and re-authorizing terminal timed-out attempts.
A per-action change may carry the person's instruction inline; a standing grant
is scoped, expiring, revocable, and reusable. Grants are wall-clock limited and
non-delegable: no grant can issue or renew another.

Granted reviewer durations may exceed the default two-hour attempt ceiling, but
never the effective run deadline, and never raise the coder ceiling. Retrying a
timed-out attempt preserves its original receipt and outcome and marks it
interrupted; only a fresh reviewer submission can produce a passing review.
Quorum reductions require the grant to state the floor it authorizes. Effective
deadlines and budgets are always derived, while pinned originals remain visible.

If the run clock has expired, the attached Driver can use `feature extend` with
`run_id`, `extend_run_hours`, a reason, and either the person's `human_source`
or a valid run-wide `grant_id`. Do not combine this with another policy change.
The extension adds hours to the previous deadline, not to the current time. It
must put the deadline in the future. It can reactivate a run stopped because
that deadline elapsed, but not one stopped for any other reason. It does
not launch work, retry an attempt, resolve a checkpoint, or change previous
review evidence. Resume the same run separately under the ordinary rules.
`feature status` shows the effective deadline, time remaining, each active
attempt's immutable cutoff and limiting budget, queued launches and their
prospective allowance, and the limits a later invocation would receive. A budget
or policy change requires an attached Driver and a human-sourced grant or inline
instruction; the controller applies it in its serialized command path. It takes
effect only on a later invocation: an extension never rewrites a running
attempt, restarts a timed-out process, or accepts its late output.

The status block keeps pending questions visible but does not advertise their
resume remedies while the clock blocks progress. A direct `feature resume` on the
expired run explains the extension requirement before trying to dispatch work.

Each supervised invocation receives its role, configured soft target where
applicable, absolute hard deadline and seconds remaining at dispatch. The same
immutable facts are written to a read-only, attempt-scoped snapshot named in the
prompt, so stock Freehand and OMP workers can check the cutoff without a live
injection channel or controller credential. A queued launch starts its allowance
when it receives the attempt; a retry is derived again from the currently
authorized limits.

### Attempt-clock reminders

While the invocation runs, the runner delivers short role-specific time notes at
eligible feedback boundaries. The cadence follows the remaining fraction of the
actual capped attempt: every five minutes above 50%, every two minutes from 25%
to 50%, every minute from 10% to 25%, and every eligible boundary in the final
10%, with a final-report warning at 5%. A threshold crossing is delivered at the
next boundary even in a short attempt; missed bands collapse into one note for
the most urgent band. The attempt snapshot and persisted state keep the clock
stable across a restart, retry or extension reload.

OMP workers keep `--no-extensions` and load the installed reminder extension
explicitly; it adds no tools, leaves tool output untouched and supplies passive
context for the next provider request. Freehand 0.1.4 workers get an
attempt-local `bash` wrapper that runs the outer `bash -lc` unchanged and appends
one labeled note after a normal completion, outside pipelines, redirections,
captured substitutions and the final JSONL result. If the snapshot, assets or
runtime are missing, delivery is disabled and the prompt plus snapshot remain the
only disclosure. Notes never extend or reset a budget, retry or cancel work,
pass an unrun check, accept late output, or act as Driver steering.

### Liveness, progress, and bounded intervention

`feature status` keeps liveness and progress separate. Each active attempt reports
whether its process is a verified owned child, a merely observed PID, a terminal
receipt, or absent; it also lists the latest durable progress evidence attributed
to that exact attempt: a checkpoint commit, a completed check, or an explicit
partial review, with `observed` and `worker-reported` sources distinct. Log
growth, heartbeats, tool-call counts and quiet periods are activity, never
progress. A queued launch is reported separately from an executing attempt, and
an attempt with no observable progress channel is `insufficient-evidence`, not a
stall.

When an executing coder has no meaningful progress for the configured fraction
of its immutable attempt allowance, status raises a bounded warning. Configure
`stall_warning_fraction` in the supervision terms; values outside 0.1-0.75 are
rejected, and the default is 0.35. The warning is recorded once per evidence
epoch, so restart does not repeat it. A long-running `bash` check is shown as an
active check and suppresses the warning while it remains observable. The warning
never cancels, retries, spends budget, passes a check or changes acceptance.

Use `tesselate_feature_workflow` with:

- `action: inspect-worker` and `worker`: read-only attempt, liveness, progress,
  warning, deadline, salvage, partial-review, log path/size and remedies. It does
  not require an attached Driver or return raw log content.
- `action: steer`, `steer_kind: NARROW_SCOPE` or `RETURN_VERDICT`, a reason and
  optional `note`: queues bounded guidance for the next invocation and records
  the actor, reason and prior attempt. The current invocation is reported as not
  having received it.
- `action: steer`, `steer_kind: STOP_AND_REPORT`, a reason: cancels only a
  verified owned runner request. An ambiguous PID returns
  `reconciliation-blocked`; no signal and no replacement is authorized.
- `action: replace`, `worker`, a reason and a different `model` and/or `note`:
  authorizes a later replacement after the attempt is terminal. It preserves
  recoverable coder work first, records lineage and spent allowance, and launches
  nothing. Resume with `retry: true` and a reason; the next invocation receives a
  new brief once, while the old outcome and spent attempts remain unchanged.

### Resume Reconciliation

Ordinary resume checks active checkpoints before provisioning, resetting validation
or dispatching work. `retry: true` with a Driver reason now performs audited
operational recovery automatically: redundant failure stops are retired, stopped
review/readiness assessments and failed assessments receive bounded replacements,
and expired unstarted replacements can be prepared again within their remaining
attempts. An exhausted supervisor checkpoint may receive one additional bounded assessment
through the attached Driver's audited retry; its spent counter is preserved and
the receipt records the old and new allowance. Task retries, review rounds and
the overall run clock are not increased. A newly terminal malformed supervisor
response is retried at most once automatically in the same explicit resume; no
verdict is repaired or inferred from invalid JSON. Another malformed response
stops the invocation rather than looping indefinitely.

No historical error signature, manual checkpoint list, separately pinned
default timeout, or extra recovery-preview approval is required. Explicit timeouts
remain in force; explicitly supervised runs that omit the field use the same
120-second default as normal execution. Unknown legacy configuration is not guessed.

An answered run-level workflow-failure pause can be released when the Driver
supplies `human_source` attributing the person's explicit continuation request.
The original answer and proposal remain unchanged in a superseded checkpoint;
the native recovery receipt records the source and released IDs. Supervisor
packets mark that answer as inactive history and include the release provenance.
A free-text retry reason alone cannot release a human pause. Pending questions
and product decisions still require their exact answer through `feature resolve`.

Detailed `feature status` includes `checkpoint_supersessions`, linking each
superseded checkpoint to any recorded replacement. When exactly one Driver repair
receipt names the checkpoint, its actor, reason, event, time, and human source
are shown. Other paths and missing or ambiguous receipts report attribution as
unavailable; a replacement link alone does not establish who acted or why.

If an open attempt has no terminal receipt and may still launch or run, the
reconciliation refusal identifies its attempt, worker, role and deadline. Keep
its output, do not launch a replacement, and retry reconciliation when a verified
terminal receipt is available or after the deadline. Reconciliation does not
itself authorize a replacement or override other safety gates.

Every pending replacement assessment refreshes its packet and evidence version
from current coordinator facts before its remaining attempt starts, including
review reconciliation rather than readiness alone. A stale historical packet is
not grounds to deny reassessment, but task/candidate ownership, live/unknown work,
independent reviews and exact-SHA final validation remain protected. Refresh does
not rewrite the old packet, renew the replacement clock, or reset attempts.

Recorded answers that are not explicitly released still follow the existing
apply/after-human reasoning path. Resume reports the specific unresolved question,
unknown task scope or exhausted assessment rather than dispatching past it. Neither
normal resume nor automatic repair changes the specification, run clock, task/review
budgets, or an admitted execution receipt. Recovery is one operator request, not a
new implementation run and not permission to fabricate a pass.

## Controller Guarantees

- Hashed immutable current specifications, explicit authorization provenance,
  planning-phase claim/assignment guards and strict proposal schemas.
- Scoped evidence includes task/review rounds/dispositions, relevant instructions,
  deliveries, checks, resolutions and human outcomes. Heartbeats/session renewal
  do not invalidate decisions. Finding IDs must belong to the exact run/task/
  candidate round, not merely appear somewhere in prose.
- Atomic decision application records stable task/candidate action intents.
  An unrelated task's Continue cannot dispatch work. Unresolved questions and
  stops block affected dispatch; current-spec completion and independent reviews
  remain separate from a model's Ready recommendation.
- Context is bound at dispatch. The controller holds finding, action and attempt
  identities, so a reviewer cites a prior finding by the short ref supplied in its
  prompt and the controller resolves the exact identity; a citation outside the
  listed refs is corrected in place or left unverified, never mapped to a different
  finding by guesswork. A coder names the open correction implicitly, and a missing
  `TESSELATE_REGRESSION` footer is one formatting correction turn rather than a
  replayed round.
- Immutable manifests include current specification and queued instructions;
  live controls do not rewrite them. Old attempt controls do not control a retry.
  A prompt binding, observed launch, model acknowledgment and implementation
  evidence are distinct facts. Legacy startup receipts retain their old meaning.
- One execution pool plus SQLite attempt reservations bounds coding, review,
  advisory and reasoning. Parent orchestration holds no slot while reviews run.
  Capacity waits are named in status (`capacity_waits`, reason
  `execution-capacity`), with cumulative `capacity_wait_ms` per worker. Queued work
  is not reported as model activity. Independent reviewers use distinct exact-SHA
  checkouts and identities. A
  durable incomplete review preserves unverified items and contributes no pass.
- Evidence is referenced, not inlined. Full review bodies, advisories and check logs
  are immutable, hashed artifacts with stable IDs; a decision packet carries
  candidate identity, verdicts, finding IDs, severity, location and short claims, and
  the supervisor retrieves supporting prose by ID within explicit bounds. An oversized
  review is condensed by its author or admitted whole; it is never truncated. The
  complete input is measured before a checkpoint opens; when it crosses a ceiling the
  packet degrades in ordered tiers (compact claims, grouped disposition ledger,
  review-level counts) without dropping a verdict, finding identity or unresolved
  group. A packet distinguishes a failing check from one that never ran.
- A separate runner owns its child process group and absolute deadline, including
  after controller death. Its private terminal receipt pins attempt and log hash.
  Graceful zero-exit output after timeout remains timed out. Recovery does not
  signal an unverifiable PID or infer a successful exit from a final log.
- Attempt lifecycle is `reserved → running → terminal`, and each step needs
  evidence. A reservation is validated before it is stored, so a rejected intake
  leaves no attempt behind. Observed launch evidence moves a reservation to
  running; only that observation does, so a bound prompt alone is not a launch.
  `reconcile_attempt` settles an open attempt from its own evidence: a verified
  terminal receipt decides the outcome even before the deadline, a reservation
  that never launched and holds no receipt is closed as pre-launch, and a launched
  attempt without a receipt stays open until its deadline. Only that last case is
  ambiguous, and it is the only one `resume` reports as needing a person. `resume`
  reconciles every open attempt before it decides whether to ask for a retry.
- Duplicate groups retain original finding/reviewer attribution. Correction
  briefs are reconstructed from durable current actions, not all historical
  findings. Resolution requires a later candidate and the project's required number of
  explicit independent assessments for each resolved group. A may resolve while
  unrelated B still rejects the current candidate; omission alone proves nothing.
  Behavioral fixes require action/finding-specific fail-before/pass-after probes.
  The pre-fix exit must carry a verified behavioral assertion receipt. A plain
  nonzero exit (including build, dependency or runtime failure) is inconclusive;
  a green pre-fix run did not reproduce the issue. Currently the controller
  observes uncaught `node:assert` failures from direct `node <script>` probes.
  Scripts that catch errors, use other test runners, or delegate the check to a
  subprocess need an equivalent direct assertion or a separately authorized
  verification alternative. Do not make a build error count by asserting on its
  exit code. Existing receipts without this observation remain auditable but
  cannot establish a new behavioral resolution. Previously recorded resolutions
  are not rewritten. Final validation still uses its approved command and
  normal exit-status rule.
  A newly committed regular test under `.tesselate-regressions/` can be recorded
  using a `TESSELATE_REGRESSION` manifest with `action_id`, `path`, and its exact
  `node <path>` or `bun <path>` command. The controller pins its payload/source,
  runs that same test against rejected and revised implementations, and never
  overwrites original source or weakens the full integration validation command.
  A plan may cover several finding groups in the same correction action. Probe
  identity and recorded coverage describe the entire immutable plan, so those
  groups share one before/after pair. Resolution remains group-scoped: each
  group still needs explicit independent reviewer assessments. A terminal probe
  receipt can be reconciled after a controller restart without rerunning its
  child. Retained legacy group-scoped probes block new execution with an explicit
  reconciliation error; they are not silently migrated, discarded or rerun. This
  does not authorize recovery from an applied stop. Evidence admission reports the
  specific rejection, including expected/submitted plan coverage.
- Reasoning artifacts are immutable typed blobs admitted from controller-received
  advisory Markdown, not model-selected filesystem paths. Lookup enforces an
  8 KiB excerpt, eight reads, 64 KiB aggregate and a 30-second checkpoint clock,
  persisted across restarts. Denials are charged; exhaustion is incomplete.
  Run/checkpoint/spec/candidate and manifest hashes authorize lookup. No path,
  symlink, special-file, private environment or session-transcript retrieval API
  exists. Oversized packets/specifications block without silently omitting facts.
- Integration records an explicit delivered candidate. Readiness/completion still
  require that exact SHA, current-spec delivery, independent review and passing
  controller validation. Validation has a durable intent, independent deadline-owning
  runner, exact terminal receipt, and explicit bounded interrupted/failure retry.
  Amendments cannot discard live/ambiguous validation; an expired pre-spawn intent
  cannot start a child. Worker check claims are not controller validation.

## Readiness Review Evidence

Run-level readiness queries the coordinator's task, latest review-round and
review-verdict records directly; it does not depend on an optional task lane or
prerequisite prose. It includes contributing task heads that are ancestors of
the delivered candidate, with review IDs, round IDs, candidate bindings, authors,
required counts and actual verdicts. Missing/stale rounds, failed or unverified
checks and insufficient distinct non-author passes block before a model launch.
The normal 32 KiB limit remains for the native tuple, supervisor envelope and
prompt together; evidence is not silently truncated. A genuinely unrepresentable
input names the stage, affected run/task/round/SHA, measured bytes, limit and safe
remedy, and admits no proposal.

The Driver may request reassessment of an applied stop while preserving the
original packet, decision and spent attempt. A pending replacement readiness
checkpoint receives a controller-refreshed packet before its remaining assessment
attempt starts. Refresh cannot alter an original, running or decided checkpoint,
renew its window, or charge/reset attempts. Incidental failed checkpoints can be
retired explicitly by the Driver without another assessment. Completed reviews
and exact-SHA validation are reused, not rerun merely to repair readiness.

## Driver Operational Authority

An attached Driver can use `feature repair` with a reason and an explicit batch
of stop supersessions, checkpoint retries, verified regression-probe imports,
or unadmitted probe retries. The native `workflow.repair` capability is general
operational authority: no historical error signature or new human approval
preview is required. Native transactions fence the current run, work evidence,
attachment and projection; an audit receipt records every target and imported
execution's provenance. Existing records are retained, not patched by hand.

Live/ambiguous execution, human-owned choices, immutable admitted evidence,
independent reviewer assessments, final validation, attempts and run limits keep
their separate protections. Retrying an undecided or stopped checkpoint refreshes its
bounded assessment window, not its spent attempt count or run deadline. Driver
credentials default to 72 hours and renew during active controller operation;
other role sessions remain 12 hours. These operations add no gameplay tick work;
receipt import reads at most 256 KiB each for request/receipt and streams at most
64 MiB of log per import, with at most 32 operations per transaction.

## Recovery Limits And Deferred Scope

`feature reconcile` can inspect/revalidate exact terminal receipts without
launching replacements or clearing semantic/validation gates. Uncertain spawn,
missing receipt, dirty/conflicting Git state or unverifiable process identity
remains blocked; preserve branches, worktrees, logs and uncommitted work. Supervised bridge records are rebuilt from their private SQLite projection; old
legacy forms without such evidence still require explicit reconstruction. Actual
worktrees, immutable artifact logs and runner receipts remain referenced evidence,
not fabricated database facts.

Retrieval budgets may be lowered per run with `supervision.retrieval_limits`
(`max_count`, `max_bytes`, `max_seconds`), within ceilings of 8, 65536 and 30.
They are pinned in each checkpoint and cannot refill on resume. No general policy/verification-command waiver, automatic editorial equivalence
reuse, or generic unknown-process repair is provided. Scoped reproduction
alternatives are described above; conservative revalidation and blocking unknown
process state remain deliberate safety boundaries, not successful recoveries.
External notification transports/dashboards are not added; durable status and
milestone replay remain available without them. Provider metering is excluded,
not deferred. Do not describe service-free fixture success as proof of actual
installed-harness compatibility, model quality, or a controlled performance win.

## Service-Free Verification

Run the exact controller gate on the delivered integration SHA:

```sh
bun omp/validate.ts
```

It sequentially runs `cargo build`; `cargo test` with child `TMPDIR=/tmp`;
`bun omp/run-tests.ts`; `node omp/commands.test.ts`;
`node omp/tests/run-state.test.ts`; `node omp/tests/provisioning.test.ts`.
A nonzero child exit stops the sequence and is propagated; signal/spawn failure
is failure. No provider call or shared application service is required.

Fixtures use real coordinator/Git state and fake harnesses. They cover phase
approval, decline/staleness, explicit adoption, serial/parallel exact-SHA review,
duplicate/current-only correction with actual fail-before/pass-after evidence,
missing/mismatched model acknowledgment and bounded retry, stock final-only results,
next-invocation guidance, owned cancellation, bounded lookup, soft incomplete
verdicts, hard timeout
replay, Driver authority, and detached duplicate-launch exclusion. Fresh-controller
crash tests cover reservation, decision application, terminal receipt before
acknowledgment, acknowledgment, review submission, finding disposition, validation
evidence and run completion, with a second recovery asserted inert. They are
supporting evidence, not independent review or controller acceptance.

See [the acceptance evidence map](reasoning-supervisor-acceptance.md) for scenario-by-scenario coverage and explicit capability limits.
