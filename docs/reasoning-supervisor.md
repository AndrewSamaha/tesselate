# Opt-in reasoning supervision

The approved target is [reasoning-supervisor-spec.md](reasoning-supervisor-spec.md).
Supervision remains explicitly opt-in. Legacy runs keep their choice owners,
limits, commits, review history, and existing execution path unless explicitly
adopted. Provider token/cost/billing/usage metering is **out of scope**, not a
pending deliverable. Existing provider-limit errors and credential protections
are unchanged.

## Revised Target And Implementation Gap

The approved target now requires **unmodified stock harnesses**. No Freehand
changes, custom capability strings, confined-reasoning protocol, startup event,
or live injection channel are prerequisites. Tesselate must use ordinary
prompt/result interfaces, record prompt/launch/model-ack evidence separately,
and deliver guidance at invocation boundaries. See specification sections 3.1,
4.3, 6.3, 9, and 11.1 for execution, trust limits, role prompts, and acceptance.

**This is a specification revision, not an implemented stock execution path.**
The capability checks, startup-receipt gates, and custom-protocol tests described
below remain current implementation behavior. They must change on Tesselate's
side; do not modify Freehand or add fake protocol advertisements to bypass them.
The commands below describe that existing path, not a stock-harness setup recipe.

The revised target retains controller authority, required independent reviews,
exact-SHA validation, bounded attempts, and recovery. It replaces mandatory
runtime receipts with honest prompt/launch/model-ack evidence, makes live steering
optional, and requires cancellation/reconciliation when work must stop now.
Same-user shell agents are not sandboxed by prompts or separate worktrees.

## Current Capability Reality

Do not enable supervision expecting a prompt to add capabilities to a harness.
The installed stock Freehand help documents JSON execution and resume, but not a
confined reasoning interface, startup receipts, or live injection. Stock OMP's
read/grep/glob selection likewise does not confine retrieval to authorized IDs.
Those adapters cannot currently complete a supervised rollout:

| Capability | Implemented Controller Behavior | Stock Subprocess Availability |
| --- | --- | --- |
| Confined reasoning | Declarative proposals and bounded ID-based artifact lookup across process boundaries | `reasoning-capability-blocked`; a prompt is not tool confinement |
| Startup acknowledgment | Exact attempt/manifest adapter event, observed before tool/result events; final acknowledgment separately required | `startup-ack-blocked`; no final-only fallback |
| Live controls | Attempt/revision-scoped queue and receipt validation; result remains blocked without receipt | `delivery-blocked`; no invented message-reading tool |
| Soft verdict request | Runner sends typed RETURN_VERDICT through a supported adapter channel; records acknowledgment or delivery block | No supported channel; hard deadlines and prompt tool-call guidance still apply |
| Tool-call telemetry | Existing observed event counts and review guidance | Availability depends on event format; absence is not proof of zero work |

A repository-owned adapter protocol is exercised by deterministic fake harnesses,
not asserted to exist in installed runtimes. A supported adapter advertises the
specific protocol in offline help, and must actually implement it:
`TESSELATE_ADAPTER_PROTOCOL=1` for a startup event,
`TESSELATE_REASONING_PROTOCOL=1` for confined declarative reasoning, and
`TESSELATE_LIVE_CONTROL_PROTOCOL=1` for typed controls over its supported input
channel. Advertising alone is not a receipt. Startup events bind the exact
`TESSELATE_STARTUP_ATTEMPT` and `TESSELATE_STARTUP_MANIFEST`; the runner validates
both. Controls require matching acknowledgment events. No controller credential
is given to a model. This is not an unsupported launcher fallback or permission
to modify another repository/installed harness.

These interfaces describe the superseded custom-protocol design. Their absence
currently blocks the affected supervised implementation, but is no longer an
external harness deliverable. The pending fix belongs in Tesselate's execution,
delivery, and acceptance rules. Until implemented and verified, do not claim
stock supervised support or bypass the checks by inventing receipts. Legacy,
non-opted-in execution is not silently migrated.

## Start And Observe

For a capable adapter, add this fragment to the approved graph start request:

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
- Immutable manifests include current specification and queued instructions;
  live controls do not rewrite them. Old attempt controls do not control a retry.
  A startup receipt, final receipt and implementation evidence are distinct facts.
- One execution pool plus SQLite attempt reservations bounds coding, review,
  advisory and reasoning. Parent orchestration holds no slot while reviews run.
  Capacity waits are named in status (`capacity_waits`, reason
  `execution-capacity`), with cumulative `capacity_wait_ms` per worker. Queued work
  is not reported as model activity. Independent reviewers use distinct exact-SHA
  checkouts and identities. A
  durable incomplete review preserves unverified items and contributes no pass.
- A separate runner owns its child process group and absolute deadline, including
  after controller death. Its private terminal receipt pins attempt and log hash.
  Graceful zero-exit output after timeout remains timed out. Recovery does not
  signal an unverifiable PID or infer a successful exit from a final log.
- Duplicate groups retain original finding/reviewer attribution. Correction
  briefs are reconstructed from durable current actions, not all historical
  findings. Resolution requires a later candidate and the project's required number of
  explicit independent assessments for each resolved group. A may resolve while
  unrelated B still rejects the current candidate; omission alone proves nothing.
  Behavioral fixes require action/finding-specific fail-before/pass-after probes.
  A newly committed regular test under `.tesselate-regressions/` can be recorded
  using a `TESSELATE_REGRESSION` manifest with `action_id`, `path`, and its exact
  `node <path>` or `bun <path>` command. The controller pins its payload/source,
  runs that same test against rejected and revised implementations, and never
  overwrites original source or weakens the full integration validation command.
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
not deferred. Do not describe this delivery as full target support while these
limits or the pending stock-harness implementation gap remain.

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
missing/final-only receipt, bounded lookup, soft incomplete verdicts, hard timeout
replay, Driver authority, and detached duplicate-launch exclusion. Fresh-controller
crash tests cover reservation, decision application, terminal receipt before
acknowledgment, acknowledgment, review submission, finding disposition, validation
evidence and run completion, with a second recovery asserted inert. They are
supporting evidence, not independent review or controller acceptance.

See [the acceptance evidence map](reasoning-supervisor-acceptance.md) for scenario-by-scenario coverage and explicit capability limits.
