# ADR-0013: Model the driver as a first-class role

## Status

Implemented, with the operational-authority amendment below.

## Context

Tesselate runs are driven by a session that talks to a person, decides when to
resume a stopped run, answers or relays gates, and chooses whether to publish.
That participant is real and load-bearing, but it is not modelled. `Role` has
exactly four variants — `Supervisor`, `Coder`, `Reviewer`, `Cli` — and the
human-facing session authenticates as `Supervisor`.

That conflation has a concrete cost. The driver holds the same credential the
graph engine uses to disposition reviews, repair tasks, and complete runs. It
also holds no declared identity in the run, so a run record cannot say who
drove it, when they attached, or whether a decision was made by the run's
supervisor or by a person's proxy. In one observed run the driver ran test
suites repeatedly, patched a shared fixture, and cleaned stray files out of a
reviewer checkout, none of which is a driver's job. Nothing in the system
prevented it, because nothing distinguished the two roles. The only rule
against it was prose in a skill file.

Notifications are equally unmodelled: `recordNotification` writes to a
`NotificationChannel` of `tool_result` or `agent_message`, and `notify_webhook`
is a single configured string. Nothing states *which role* should be told when
a run stops, fails validation, or finishes.

## Decision

**D1. Add `Role::Driver` to the role model.**

Driver is a control-plane role, not a graph participant. It survives across
runs, talks to a human, and must not be represented as a worker node with a
brief and a budget. It sits alongside `Supervisor`, with strictly fewer rights.

**D2. Capabilities are enumerated per role, not per call site.**

Driver may: `feature await`, `feature status`, `feature templates`, `steer`,
`continue` with a driver-owned decision, `resume`, `reconcile`, `prune`,
`messages.send`, and `publish`/`approve-publish` only after a recorded human
approval.

Driver may not: `workspaces.request`, `reviews.submit`, `reviews.disposition`,
`tasks.claim`, `tasks.submit`, `tasks.disposition`, `tasks.repair`,
`runs.complete`, or any operation that opens a task checkout or executes
validation. A driver that cannot open a workspace cannot run a test.

Supervisor retains its current capabilities. Reviewer and coder are unchanged.
The capability table is the enforcement point; prose is not.

**D3. The driver has its own credential.**

The bridge today has one `supervisor_credential_file`. A driver session
authenticates with a separate `driver_credential_file`. Every event and audit
line then records which participant acted, so "who dispatched this correction"
is answerable after the fact without inference.

**D4. A run records its driver.**

Add `driver: Option<DriverAttachment>` to the run, where attachment is
`{ actor_id, session_id, attached_at, detached_at? }`. Consequences:

- `status` reports whether a driver is attached.
- A decision that requires a driver (`resume` after a stop, a choice that
  reverts a failed validation) is refused when no driver is attached, instead
  of being silently accepted from a stale session.
- Reattaching records history rather than overwriting the previous driver.

**D5. Notification routes to roles, declared per run.**

A run declares a subscription such as:

```toml
[notify]
on_validation_failure = ["driver"]
on_stop = ["driver", "supervisor"]
on_completion = ["human"]
```

`notify_webhook` remains as a transport for a role's delivery, not as the
routing decision. This allows a run to be driven on one machine while a
different person is informed when it stops.

**D6. Driver decisions are logged with their role and rationale.**

Driver-driven transitions record `role: driver` plus the reason supplied at the
call. A run's history then distinguishes "driver retried with a correction task"
from "driver bypassed the gate," which is exactly the distinction that was
unavailable in the observed run.

**D7. Gate ownership binds the driver.**

`choose` nodes already declare an owner of `worker`, `driver`, or `human`. The
driver may answer only `driver`-owned gates. It must relay a `human`-owned gate
to the person verbatim and submit the person's answer; it may not substitute
its own judgement. This makes the existing "never answer approvals yourself"
norm a checked rule rather than a convention.

## Operational-authority amendment (2026-12-14)

Driver is now an empowered control-plane operator, not a relay that needs a new
case-specific recovery API for each orchestration failure. The native
`workflow.repair` capability permits the attached Driver to submit an audited,
atomic `driver_repair` batch through `feature repair` (or `supervision.command`).
A nonempty reason and explicit targets authorize routine operational recovery;
there is no additional human preview/approval ceremony and no error-string
allowlist. Drivers can release applied stops, retry undecided checkpoints using
remaining attempts, admit actual retained regression-probe executions, and retry
terminal unadmitted probes within their existing attempt budgets.

Stop decisions and execution receipts remain in history. Imported evidence is
bound to the durable controller intent, source/task/plan, actual request/receipt,
log hash and recorded execution times. Importing a pre-fix failure does not turn
it into a passing check. The operation cannot fabricate independent reviews,
replace final integration validation, resolve human-owned choices, reset attempt
counters, change run limits, or modify live/ambiguous work. Superseding an applied
stop is a deliberate Driver decision recorded with actor, reason and event ID.
This extends D2's operational permissions, not worker or reviewer authority. An explicitly attributed later human continuation can release an
answered run-level operational pause through the same audited repair capability;
the old answer remains in history and the native receipt records its release.
This is not authority to answer a pending question or override a product choice.
`resume` can assemble these operational repairs automatically; the human need not
approve a new recovery ceremony or identify controller checkpoint IDs.

Driver credential lifetime is 72 hours from issuance/renewal. Other roles retain
12-hour defaults and assignment leases retain their separate lifetime. A running
controller renews the Driver too. Reinstallation renews a usable configured
Driver without replacing its actor/session or attachment. Expiry/revocation
checks remain mandatory; upgrading does not revive an expired credential.

## Consequences

- The driving session loses the ability to run tests, open workspaces, and
  mutate task state. Diagnostic questions that currently default to the driver
  must be answered by a dispatched task or by the run's own validation step.
  This is the intended effect: it removes the incentive that produced the
  observed drift.
- Because the driver can no longer verify work directly, validation
  completeness matters more. A run whose `validation_command` covers one
  component will still be trusted for the others. Multi-step validation —
  separate commands run in sequence, each with its own log, failing fast — is a
  prerequisite for relying on the driver's reduced role.
- Existing runs and credentials are unaffected: `Supervisor` keeps every
  capability it has today, and a deployment that does not create a driver
  credential behaves as it does now.
- `RunRecord` and the run summary gain an optional field; older records load
  with no driver attached.
- Reattaching a driver after a crash is explicit. An expired or detached driver
  session cannot resume a stopped run without recording a new attachment.

## Open questions

- Whether `Role::Driver` replaces `Role::Cli` for one-shot commands or coexists
  with it. The CLI currently authorizes some operations broadly; a driver
  should not inherit that breadth.
- Whether the capability table lives in `coordination::sessions` alongside
  `require_role`, or as a declarative table consumed by the MCP service.
- Whether driver attachment should expire on a TTL like an assignment lease,
  and what a run should do when it does.

## Phase 1 implementation

F05 issues `credential issue --role driver` through the existing credential
issuance and private-file path. OMP/Freehand installation also creates a
separate `driver_credential_file` (reinstall to upgrade an existing installation).
The supervisor credential remains the graph engine's credential; driver control
operations authenticate with the driver credential.

F04 exposes `runs.driver.attach` and `runs.driver.detach`, each taking `run_id`
and a nonempty `reason`. In the CLI use `call tesselate.v1.runs.driver.attach`
with the driver credential and an idempotency key, or `feature attach` with a
JSON request containing `run_id` and `reason` (and `repo` when needed). The OMP
workflow tool accepts `attach` and `detach` actions with the same fields.
An active attachment must be detached before another session attaches. The
latest attachment is on the run; each immutable attach/detach event preserves
the full attachment and reason, including earlier drivers.

`runs.driver.decision` records `retry` or `publish_approval` and its supplied
reason. It checks that the authenticated actor **and session** match the active
attachment, guarded against concurrent detachment. Validation retries require
`retry: true` and `reason`; publish approvals also require `reason`. A missing
attachment or a stale session is recoverable and never clears failed validation
state. Canonical run reads include the attachment; feature status includes
`driver_attached`.

The F02 run and validated-project rows contain JSON. `Run.driver` and
`ValidatedProjectConfig.notify` use serde defaults for absent fields, so existing
SQLite rows and exported records need no SQL migration. Existing role strings
and credentials are unchanged. Attachment history uses the existing event table;
there is no new log or scheduler.

The capability table is a role ceiling: existing assignment/ownership and
coder/reviewer-only checks still apply, including where the supervisor must use
a worker credential. It does not grant supervisors new worker authority.

**D5 follow-up — notification delivery:** `[notify]` routes parse into typed
recipients (`driver`, `supervisor`, `human`) and persist with project policy;
role-based delivery and per-run subscription overrides are not wired.

**D7 follow-up — gate ownership enforcement:** `GateOwner` has typed serde
parsing; workflow `choose.owner` already parses worker/driver/human. Binding
answers to the authenticated owner, including human approval provenance, remains
a separate change. Recording a publish approval here is audit evidence, not new
ownership enforcement.
