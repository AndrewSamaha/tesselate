# Operator recovery guide

This guide describes the operator-facing start, status, and recovery surfaces for
Tesselate runs. It covers the failures recorded in the Bitwars acceleration
retrospective and the safety boundaries that remain. It is not a replacement for
[the recovery specification](recovery-and-traceability-spec.md).

The rule for every stop is the same: the status names the condition, the object a
person must inspect, who can act, and the supported operation. A status never
promises an automatic retry.

## A complete valid start

`start` takes one JSON object. `graph` and `template` are alternatives: supply
exactly one.

```json
{
  "goal": "Add bounded braking to the movement system; the accepted specification is in docs at the commit named below.",
  "acceptance_criteria": "Moving entities stop at the target without overshoot; the engine and sim suites pass.",
  "constraints": "No shared services in task worktrees; read the repository AGENTS.md.",
  "base_branch": "main",
  "validation_command": "cargo test --locked",
  "template": "feature@1",
  "supervision": { "enabled": true }
}
```

Omit `validation_command` only when the repository's `.tesselate.toml` supplies
`[validation].command`. The request is the approval; there is no separate start
prompt. Do not put credentials in a request.

### Field types and limits

| Field | Type | Limit | Notes |
| --- | --- | --- | --- |
| `goal` | one JSON string | 4,000 UTF-8 bytes | Required. A long specification belongs in a committed file, not here. |
| `acceptance_criteria` | one JSON string | 8,000 UTF-8 bytes | Required. A JSON array is rejected; join the criteria into one string. |
| `validation_command` | one JSON string | 4,000 UTF-8 bytes | Required after the repository default is resolved. |
| `constraints` | one JSON string | Counted in the total | Optional; an empty string is allowed. |
| Total specification | the exact object sent to the coordinator | 16 KiB (16,384 UTF-8 bytes) | Includes requirements, references, scope, and a null supervision field. |

Validation distinguishes four facts and never echoes the private value:

| Input | Reported condition | Example next step |
| --- | --- | --- |
| Field absent | `Missing goal: expected one nonempty string…` | Add the field. |
| Whitespace only | `Blank goal: … received 3 bytes containing only whitespace` | Supply the actual text. |
| Array, object, number, null | `Invalid acceptance criteria: expected one string but received a JSON array…` | Send one string. |
| Over the limit | `Oversized goal: expected at most 4000 UTF-8 bytes; received 4001 bytes (1 over)` | Shorten it or reference a committed specification. |
| NUL character | `Invalid goal: expected a string without NUL characters…` | Remove control characters. |

Byte counts are UTF-8, not characters. A euro sign is three bytes and an emoji is
four.

## Large specifications and the Bitwars base guard

Bitwars runs must base on the local `main` branch, and that branch must have an
upstream and zero divergence. The guard exists so integration starts from the
reviewed upstream state. It is retained.

The safe pattern for documentation-led work is to keep the specification on a
separate docs branch and reference it by immutable commit SHA:

```sh
# On the docs branch, not on main.
git switch docs/entity-acceleration
git add docs/requirements/entity-acceleration.md
git commit -m "Document entity acceleration"
DOC_SHA=$(git rev-parse HEAD)
git cat-file -e "$DOC_SHA:docs/requirements/entity-acceleration.md"

# Back on the clean, synced main checkout, start with a short goal.
git switch main
git fetch
git pull --ff-only
git rev-list --left-right --count origin/main...main   # must print 0<TAB>0
```

Then put this in the goal:

```text
Read the approved specification with: git show <40-hex-sha>:docs/requirements/entity-acceleration.md
```

Task worktrees are Git worktrees of the same repository, so they share the object
database and the SHA resolves. Do **not** base the run on the docs branch, do not
move `main` to carry documentation, and do not force-move a branch whose commit a
run references. Use distinct names for the docs branch and the run's publish
branch.

The guard messages distinguish a wrong branch, a missing upstream, and a
divergence, and each one names the safe next step.

## Unfinished runs and `independent_work`

A new supervised start is refused while any other run in the repository is
unfinished. This prevents a new intake from silently replenishing a spent budget.
The error lists up to ten run IDs with a bounded, control-character-free goal
summary, and says:

- Inspect one with `feature status <run_id>`.
- Resume or continue the same run. `feature adopt` changes a recorded
  specification; it does not reset budget.
- Only when the work is genuinely independent, not a retry, may a real human
  explicitly attest it by adding `"independent_work": true` to that exact start
  request.

Never set `independent_work` on the person's behalf. In the OMP tool the
attestation is a separate confirmation after the person says the work is
independent. In Freehand, the request field is the human's attestation.

A second guard rejects a new run whose goal and acceptance match existing
approved work; it names the run IDs to resume or continue.

## Credentials, attachment, and authority

These are three different conditions:

| Condition | Coordinator message | Right next step |
| --- | --- | --- |
| Supervisor credential expired | `unauthenticated session` | `tesselate install freehand`. It renews the expired session from the stored token and preserves run history. |
| Supervisor credential revoked | `unauthenticated session` | A revoked session cannot renew itself. Restore the credential from a private backup, or select another active Supervisor credential with `--credential-file`. |
| Supervisor credential file missing | `unauthenticated session` plus a missing-file status | Restore it from a private backup, or run `tesselate install freehand` if another active Supervisor credential remains. The initial bootstrap is single-use; install cannot create a second Supervisor from nothing. |
| Missing Driver credential | the bridge reports the Driver file is missing | `tesselate install freehand`; with a valid Supervisor it reissues a Driver without changing run history. |
| Driver credential valid but not attached | `no driver attached for this session` | `feature attach --run_id <id> --reason <why>` with the configured Driver. |
| Credential authenticated, role not allowed | `role is not authorized for this operation` | Use the role that owns the operation; attach the Driver for Driver decisions. Reissuing or widening a credential cannot bypass this check. |
| Model-provider login problem | provider's own error | Sign in to the provider. This is unrelated to coordinator authentication and cannot repair a Tesselate credential. |

Driver sessions last 72 hours from issuance or successful renewal; other roles
retain the 12-hour default. The active controller renews the Driver alongside its
worker and supervisor credentials. Expired or revoked sessions cannot renew
themselves.

`feature status` keeps working when the supervisor credential has lapsed. It
returns a `credential` block with the state, detail, recovery, and remedies, plus
any local run projections marked `local_projection: true`. Those projections are
not live coordinator state until the credential is repaired.

## Stopped states

A stopped run is not an idle run and not a decision request. `idle` means no
process is running and no decision is pending: `resume` continues it without a
driver decision. A stopped run needs a correction or a checked operation.

| Observed condition | Affected object | Who can act | Supported operation | Automatic recovery |
| --- | --- | --- | --- | --- |
| A review attempt reached its hard time budget | The recorded error and the named attempt log | Driver or person | Inspect the log; `feature extend` with `review_seconds`; `feature repair` with `retry_timed_out`; then `feature resume` | None |
| Checkpoint evidence exceeds its packet ceiling | The recorded packet error | Driver or person | Reduce or restructure the evidence; use a response-correction preview when status offers one; resume | None; the packet is refused rather than truncated |
| An active or ambiguous attempt blocks recovery | The recorded `reconciliation-blocked` error | Driver | `feature reconcile` for an exact terminal receipt, or report the ambiguity; never signal a bare PID | None |
| The coordinator rejected a stored credential | The credential state in `status.credential` | Operator | `tesselate install freehand` for an expired Supervisor; restore a private backup or select another active Supervisor if revoked or missing; `feature attach` if detached | None |
| The Driver is not attached or lacks authority | The recorded attachment/authorization error | Driver | `feature attach`, then retry | None |
| The run duration limit was reached | The effective deadline | Driver or person | `feature extend` with `extend_run_hours` and run-wide human authorization, then resume separately | None |
| The specification or request was rejected | The named field or coordinator error | Person | Correct it and use `feature amend`/`adopt` with a new revision | None; a plain resume replays the same request |
| Any other recorded error | The recorded error and log | Person or driver | Inspect and correct outside the run, then resume | None |

If the last supported recovery attempt failed, that cause is preserved in
`status.failed_recovery` and appended to the blocked remedy, including when a
checkpoint question is waiting. A failed recovery must not disappear behind a
generic waiting message.

## Driver attention without polling

`feature attention` is a bounded read over the coordinator's authoritative event
history. It does not derive a second state or replay logs.

- Call it with `run_id` and no `cursor` for the first wait. Status captures the
  durable `attention_cursor` before assembling its snapshot, then the wait starts
  from that cursor. A transition that lands during snapshot assembly is replayed,
  not lost; it may therefore appear both in the snapshot and the first event page.
- Stop waiting by disconnecting or cancelling. The last returned `cursor` can be
  stored and passed back after reconnect, a coordinator restart, or a new Driver
  session. Cursor rows and event history are retained for the lifetime of the
  coordinator database; there is no automatic pruning.
- Delivery is at-least-once across reconnects: the same cursor returns the same
  `event_id` and `sequence`. Deduplicate by `event_id`. Replay is a read-only
  operation and cannot approve, retry, or publish anything.
- A known but old cursor replays every matching transition after it, so it is
  safe to store and reuse. An unknown cursor (for example after a replaced
  coordinator database) fails with `unknown event cursor` instead of silently
  skipping. Resynchronize explicitly with `feature status`: take the new
  `attention_cursor` and accept that transitions between the old cursor and the
  new snapshot are not replayed. The full history remains available with
  `include_trace: true` or `replay: true` for audit.
- Each event names its run identity and sequence and distinguishes `decision`,
  `approval`, `retry`, `stall`, `exhaustion`, `stopped`, `completed`, `request`,
  `candidate`, `evidence`, and `lifecycle`. Decision and approval events name the
  blocked object, the attributed actor, who can unblock it, and the supported
  remedy. Payload evidence, credentials, questions, and raw worker logs are not
  copied into the notification.
- Run-scoped subscriptions do not cross-deliver. A Driver may read only the run
  it is attached to; an unscoped Driver read, an unattached run, or another run
  is denied. Supervisor and CLI credentials may inspect any run.
- Timeouts return `timed_out: true` with the unchanged cursor. Cancellation
  returns `cancelled: true` and no events. A quiet idle run produces no event
  and is never reported as a human decision.

## Verifying these remedies

The deterministic checks are:

```sh
bun test omp/tests/intake-validation.test.ts omp/tests/intake-guidance.test.ts omp/tests/credential-status.test.ts omp/tests/status-signal.test.ts omp/tests/attention-stream.test.ts
cargo test --lib status
cargo test --lib coordination::application::tests
cargo build
python3 freehand/smoke.py target/debug/tesselate
```

The Freehand smoke fixture installs into a disposable home and state directory,
then verifies a wrong-type rejection, a missing supervisor credential reported by
status, reinstallation, the attach boundary before an unattached Driver
operation, and a complete run without touching the repository's real state.
