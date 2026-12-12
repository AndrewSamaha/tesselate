# Opt-in reasoning supervision

The initial implementation of the [reasoning supervisor specification](reasoning-supervisor-spec.md)
is available for new, explicit workflow graphs. It is not a migration of legacy
runs, and it does not change existing driver-owned graph choices.

## Start and Observe

Add the following to a normal Freehand `feature start` request:

```json
{
  "supervision": {
    "enabled": true,
    "phase": "implementation",
    "max_checkpoint_seconds": 120,
    "max_review_seconds": 1200,
    "max_worker_seconds": 7200
  }
}
```

This fragment supplements the goal, acceptance criteria, constraints, base branch,
validation command, and graph; it is not a complete start request. Deadlines must
be finite integers from 1 through 7200 seconds. Omitted deadlines use the values
shown. A checkpoint allows two assessment attempts; a failed worker label allows
two process attempts. Existing task, review-round, duration, and concurrency
limits remain authoritative and cannot be raised by a model.

For opted-in Freehand runs, `start`, `continue`, and `resume` with a run ID detach
automatically. They return a launch ID, PID, private receipt path, and private log
path. A receipt confirms launch, not acceptance or completion. A start receipt
may not yet have a run ID; consult its log or repository `feature status` for it.
The inherited OS lock prevents two controllers from driving the installation at
once. Legacy invocations still need the documented background-launch workflow.
An interrupted setup resumed without a run ID also needs that background workflow.

Use `feature status` with the full run UUID for bounded snapshots. Supervisor
checkpoints, pending questions, specification revision, and blocked delivery
attempts come from SQLite. Normal human checkpoints are not controller crashes.
Existing harness confirmations retain their answer-map protocol.

## Relay a Human Decision

A reasoning escalation is persisted with a stable checkpoint ID, specification
revision, evidence version, question, choices, recommendation, rationale, and
blocked scope. Show the complete packet to the person. Never treat the
recommendation as their answer.

Attach the liaison's Driver session using `feature attach`, then pass the exact
response to `feature resolve`:

```json
{
  "run_id": "<full-run-UUID>",
  "checkpoint_id": "<checkpoint-UUID>",
  "spec_revision": 1,
  "evidence_version": "<version-from-status>",
  "choice": "<exact-offered-choice>",
  "human_source": "The person explicitly selected this choice in our conversation."
}
```

A stale revision, changed evidence, unoffered choice, detached Driver, or
Supervisor trying to supply the human answer is rejected. `resolve` records the
answer without driving the run. Invoke `resume` afterward; a fresh reasoning
checkpoint consumes the answer as evidence, not as a fabricated review verdict.

## What the Controller Enforces

- Immutable, hashed specification revisions, including planning/implementation
  phase and stable requirement IDs. Common global planning-only restrictions
  cannot remain in an implementation specification.
- SQLite checkpoint states, scoped evidence fingerprints and event cutoffs,
  strict allowlisted decisions, optimistic transaction fences, and idempotent
  application. Relevant task/review changes invalidate pending proposals;
  routine session heartbeats do not.
- At most 16 KiB of specification, 32 KiB of packet, 16 KiB of proposal, and
  4,000 characters of decision summary. Oversized evidence blocks; requirements
  and findings are not silently truncated. Supervision history is capped at
  4 MiB, and evidence collections are bounded.
- Duplicate finding groups retain every original finding/reviewer identity.
  Corrections receive current unresolved findings rather than the entire
  historical finding stream. `correction_required` is not a claim of a fix;
  changed commits and the existing independent-review gate establish resolution.
- One execution pool covers coders, reviewers, advisory workers, and reasoning.
  Waiting orchestration does not hold a slot. Reviewers use distinct identities
  and checkouts pinned to the same candidate. One review failing does not erase
  another review's evidence.
- Assignment prompts contain immutable instruction manifests, scoped to actor,
  attempt, task, specification, and reviewer candidate SHA. The worker must echo
  its manifest acknowledgment in its final result before that result is accepted.
  Acknowledgment proves receipt, not correct implementation.
- Task-scoped queued guidance is included in new prompts. Old attempt-scoped
  stop controls do not affect replacement attempts. Current subprocess adapters
  do not provide live injection: steering reports `delivery-blocked` and blocks
  the affected attempt's result rather than claiming a nonexistent tool works.
- Completion additionally requires current-specification delivery evidence,
  applied readiness, and controller validation of the exact reviewed integration
  SHA. A `ready` proposal cannot bypass independent review or approve publication.

The public coordinator operations are `tesselate.v1.supervision.snapshot` and
`tesselate.v1.supervision.command`, available through CLI and MCP. Snapshot reads
allow Supervisor, Driver, and CLI sessions. Mutations belong to the controller;
only the attached Driver can resolve a human escalation. Models receive no
controller credential and cannot submit arbitrary executable actions.

## Rollout Boundaries

This is an initial opt-in implementation, not completion of every rollout item
in the target specification:

- There is no live tool injection or artifact-retrieval adapter. Reasoning uses
  only its bounded packet; insufficient evidence must escalate or stop. Ordinary
  worker harnesses retain their existing tool/security restrictions.
- Soft review budgets remain prompt guidance and post-run telemetry. Hard wall
  deadlines stop incomplete processes; incomplete reviews never become passes.
  Budget-triggered live verdict requests are not implemented. Provider token,
  cost, billing, and usage metering are explicitly out of scope, not pending work;
  wall deadlines, tool-call guidance, retrieval bounds, and retry limits remain.
- A worker acknowledges at final response, not through a separate startup
  callback. The prompt manifest is recorded before launch; acceptance still
  requires the actual acknowledgment.
- Semantic specification amendments require an exact recorded human preview
  through the typed coordinator API. There is no high-level amendment editor or
  legacy adoption command. If reviewed code predates an amendment, the bridge
  stops for explicit evidence/task reconciliation and preserves all work.
- Worker/validation failures trigger bounded assessments, but cannot authorize
  automatic budget resets or destructive repair. Existing explicit repair and
  validation-retry approval paths still apply.
- External liaison notifications and aggregate performance dashboards are not
  added; pending questions, worker timelines, validation logs, and launch receipts
  survive for reconnection and inspection.

## Verification

No model provider or shared service is required:

```sh
cargo build
TMPDIR=/tmp cargo test
bun omp/run-tests.ts
node omp/commands.test.ts
node omp/tests/run-state.test.ts
node omp/tests/provisioning.test.ts
```

On macOS, the short `TMPDIR` avoids the Unix-socket path-length limit in the
coordinator integration fixtures. The smoke runner includes real-coordinator,
real-Git/fake-model tests for parallel and serial review, duplicate findings,
correction rounds, missing acknowledgment, version-bound human decisions, and
detached Freehand completion with duplicate-launch exclusion.
