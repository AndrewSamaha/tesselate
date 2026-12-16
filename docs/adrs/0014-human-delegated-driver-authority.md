# ADR-0014: Human-delegated Driver authority over run policy and gates

## Status

Accepted. Implements one grant primitive with both per-action and standing lifespans.

## Context

ADR-0013 made the Driver a first-class control-plane role with audited
operational repair. Later use showed the remaining gap is not recovery of a
specific known checkpoint, but authority to change the shape of the work itself:
quorum and review budgets, squad composition, acceptance criteria, validation,
deadlines, and gate outcomes.

The Driver is the person's proxy. If the person owns the project and instructs
the Driver to change policy, requiring the controller to approve each change is
ceremony, not safety. At the same time, a mutation that makes a review look
passed when no reviewer reached a verdict destroys the audit record future
readers rely on. Authority and truthful representation are separate concerns.

## Decision

### D1. One grant primitive, two lifespans

`AuthorizationGrant` is a durable, run-scoped record with typed scope, provenance,
expiry, revocation, and optional one-shot consumption. A per-action instruction
is a grant scoped to one action that is consumed on use. A standing instruction
is a grant covering several actions and reusable until expiry. Both resolve
through the same function and render in the same packets and status views.

A request may cite a `grant_id`, or embed a fresh `human_source` that the
controller materializes as a one-shot grant. Neither is present, or no covering
grant exists, and the operation is refused.

### D2. Grants are human-sourced and non-delegable

Grants are issued only from an explicit human statement or a recorded standing
instruction. The Driver cannot issue, extend, or renew a grant, and a grant
cannot authorize another grant. Grants expire on wall clock, not run clock, so
extending a run never silently extends the delegation behind it.

### D3. Scope is typed

Free-text scope cannot be enforced or audited. Scope names action kinds,
optional task/candidate targets, numeric ceilings, and action kinds that still
require a fresh per-action statement even under a standing grant.

### D4. Privileged actions resolve through one gate

`squad_reshape`, `acceptance_amend`, `review_waive`, `review_retry`,
`budget_change`, `deadline_extend`, `validation_substitute`, `finding_waive`,
and `attempt_retry` require a covering grant in addition to existing attachment
and quiescence checks. Narrowest covering grant wins for the audit record.

### D5. Effective deadlines and budgets are computed once

Grants extend the run deadline monotonically and raise review, worker, and
assessment budgets prospectively. All launch, reservation, dispatch, repair, and
completion checks use one effective-deadline helper. The original start time and
pinned limits remain visible; extensions are separate records.

An explicit grant may revive an active run whose original clock has passed.
A run durably stopped for duration requires the same explicit grant, not an
ordinary resume.

### D6. Waivers and human verdicts are distinct records

Three honest outcomes exist:

| Record | Meaning |
| --- | --- |
| `review.passed` by an agent | An agent completed the review and returned a pass. |
| `review.passed` by a human actor | The person reviewed it. It satisfies quorum with `reviewer_role: human` and `human_source`. |
| `review.waived` | No review occurred; explicitly accepted. It satisfies quorum only as a waiver and is shown in readiness and publish output. |

A timed-out or incomplete agent review is never rewritten as passed. A governor
may waive it, retry it, or review it as a human. Findings become `waived`, not
`resolved`, and remain in delivery summaries. Acceptance changes create real
specification revisions with prior evidence retained against its original revision.

### D7. What grants never change

Grants do not rewrite execution receipts, fabricate review verdicts, overlap live
or unknown work, reset history, or let the Driver edit implementation code. The
publish step remains a separate explicit act. This keeps reshaping policy distinct
from grading work.

### D8. Sequencing

Implement the grant primitive and resolver, then the effective-deadline helper,
then extend Driver repair to squad, acceptance, budget, retry, and waiver actions,
then render waivers, human verdicts, effective budgets, and active grants in
readiness and publish output.

## Consequences

- A failed run can be continued with one human instruction instead of a sequence
  of checkpoint-specific recoveries.
- The audit trail distinguishes what happened from what was accepted, so a
  delivered candidate cannot inherit a false claim of independent review.
- More policy lives in run-scoped records rather than global configuration; the
  controller, status views, and artifacts must present effective values, not just
  pinned originals.
- Grants add write paths that must be fenced, idempotent, and covered by negative
  tests for stale attachments, expired or revoked grants, scope escapes, and
  self-extension attempts.
