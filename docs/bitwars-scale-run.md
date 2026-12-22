# Continuous Bitwars-scale run

Status: implemented as the opt-in `bitwars-scale` recovery case.
Source: [issue #45](https://github.com/AndrewSamaha/tesselate/issues/45), the
[simulation spec](simulation-and-benchmarking-spec.md) and the
[recovery specification](recovery-and-traceability-spec.md).

## Reproduce

```sh
cargo build --locked --offline
node scripts/check-recovery.mjs bitwars-scale
node scripts/check-recovery.mjs bitwars-scale --json > bitwars-scale.jsonl
node scripts/check-recovery.mjs --validate-report bitwars-scale.jsonl
```

The case is in the extended `bitwars-scale` group, so the pull-request
`simulation-recovery` check runs it whenever coordinator, workflow, harness,
fixture or oracle paths change. Manual dispatch runs the full check by default.
The fixture has a 150-second watchdog; the local sample below took about 110
seconds. A failure names the stage and prints a rerun command.

Failure stage in a local run is the failing assertion inside
`runBitwarsScale`; the sanitized record keeps `workflow_state`, counters, SHAs
and the unmet required observation. Rerun the single case, or rerun with
`FIXTURE_KEEP_REASONING=1` against the module directly to retain the disposable
sandbox.

## One run, no resets

The case creates one temporary Git repository, one project, one supervisor
credential, one driver credential and one run. Every stage below uses that run
ID, its review rounds, receipts, budget ledger and candidate history. The only
test seams are the documented in-process fault injector and a read-side clock
offset; neither edits SQLite, `record.json`, Git refs or the host clock.

| Stage | Trigger and occurrence | Actor | Work | Candidate |
| --- | --- | --- | --- | --- |
| Intake | Oversized acceptance criteria, 1st attempt | person | 0 runs, intents or idempotency records created | none |
| Foundation | Five finding review rounds, 23 findings | 3 independent reviewers per round, 1 coder per correction | 5 coder rounds, 5 review rounds, 23 findings | `a6ddec7…` |
| Timeout | Stalled coder, 1st occurrence | attached Driver with human source | 1 salvaged checkout, 1 queued guidance, 1 authorized retry | same Foundation round |
| Clock | Controlled read-side boundary, 1st occurrence | attached Driver with human source | 1-hour deadline-only extension | no new attempt, checkpoint or revision |
| Recheck | Five omitted Foundation dispositions | attached Driver and 3 reviewers | 0 coder launches, 1 provider call, 5 confirmed assessments | unchanged `a6ddec7…` |
| Movers | Three independent rejections, 1st round | 3 independent reviewers | 16 entries, 8 overlapping locations, 23 prior resolutions, 25,384-byte advisory | `220735f…` |
| Restart | Durable correction admission, 1st occurrence | controller fault injector | 0 duplicate actions, 0 duplicate rounds | `220735f…` |
| Revision | Movers correction | coder and 3 fresh reviewers | 3 fresh passes, all 16 findings confirmed | `b58c4c9…` |
| Readiness | Validation and independent oracle | controller and oracle | validation pass, oracle pass on the exact SHA | `b58c4c9…` |

Foundation review packet sizes observed in that order: 5,295; 8,285; 9,223;
10,140; 13,102 bytes at specification revision 1. The final Movers packet keeps
all 16 findings and 23 prior resolutions; the large advisory is an immutable
artifact referenced from the packet manifest.

## Human authority and evidence

- The oversized start is refused by deterministic intake validation before any
  durable object exists; the message names the measured limit and the supported
  remedy.
- The stalled coder cannot be replaced or retried without an attached Driver and
  a human-sourced `extendPolicy`; the timed-out checkout is salvage-preserved
  first.
- The run-clock extension is deadline-only. A non-deadline policy change while
  expired is rejected, and a detached Driver cannot authorize either operation.
- The scoped recheck uses the same human-authorized repair and review-request
  operations the scoped-review prompt performs. It adds no coding round.
- The contradictory Movers verdict is clarified through one truncated receipt
  and one explicitly authorized remaining call. The two peer rejections and the
  clarified verdict survive unchanged.
- The restart happens after the correction action is durably applied. The same
  action dispatches the revision; no second action or round is created.
- Readiness is accepted only when independent review, validation and the
  `bitwars-readiness.cjs` oracle all name the delivered SHA.

## Negative controls

| Control | Expected result |
| --- | --- |
| A corrupted copy of the delivered files | The oracle exits 1 and reports `evaluation: "fail"`; readiness is not claimed. |
| A syntax-broken shipping module | The oracle exits 2, so a build failure is inconclusive, never an acceptance. |
| A missing fault trigger in a fresh state directory | `verifyFaultTrigger` reports that no trigger fired; an untriggered fault is a fixture failure. |

The coordinator rule that a compile failure alone cannot resolve a finding is
covered by the `probe-build-failure` case. This continuous run records a
build-failure *oracle* control; it does not repeat a second coordinator
correction cycle for that rule.

## Residual limits

- Five Foundation rounds and 23 findings are a deterministic synthetic history,
  not a replay of the private Bitwars ledger or its prompts.
- The scripted reviewers derive their verdicts from the checked-out files, but
  they are not live models. The case does not infer live-model quality.
- The Movers history reproduces the incident shape (three rejections, overlapping
  findings, prior resolutions, sizable evidence) and the fix path. It does not
  prove Bitwars product correctness or that every historical defect is covered.
- The run-clock and stall-warning boundaries advance only a read-side clock.
  The hard worker cutoff remains a real short budget.
- One in-memory resume seam adopts the already-created scoped review round, the
  same seam used by the existing `scoped-recheck` fixture. It does not reset
  persisted state.
- The independent oracle checks the delivered Foundation boundary and Movers
  clamp. It is a behavioral control, not a production admission gate.

## Controlled failure evidence

A plain run against a deliberately wrong expected outcome fails at the outcome
gate, not at setup:

```sh
node scripts/check-recovery.mjs bitwars-scale --expect finished
```

Observed local output:

```text
FAIL bitwars-scale 111794 ms: fixture did not reach expected outcome: finished (observed done)
Rerun from the same directory: node '…/scripts/check-recovery.mjs' 'bitwars-scale' '--expect' 'finished'
SUMMARY 0 passed, 1 failed, 1 attempted in 111794 ms
```

The recorded status remains `done`; the runner reports the expected/observed
mismatch directly and prints the exact rerun command. The real case passes in
the same checkout with the recorded `done` expectation. The negative controls
above are also evaluated on every successful run, so a corrupted candidate or a
missed trigger cannot pass silently.
