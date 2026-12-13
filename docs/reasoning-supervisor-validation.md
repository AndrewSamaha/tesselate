# Round 1 Verification Evidence

Baseline: `7a39dad7843d0c4c27987c18da0279338cd5c4ae`.
Delivery branch: the assignment's isolated checkout; no push or merge.

## Checks Executed During Implementation

- `cargo check --tests -q`: passed after the coordinator, persistence migration,
  role fences, and new regression fixtures compiled.
- `cargo test -q coordination::supervision`: passed (19 focused tests), including
  exact approval/decline, changed evidence, superseded human questions, scoped
  dispatch, bounded lookup, absolute deadlines and cross-session action replay.
- Focused Bun coordinator/Git fixtures passed for phase authorization, explicit
  same-run adoption, supported soft verdict/incomplete review, bounded retrieval,
  final-only receipt rejection, graceful timeout replay, parallel/serial reviews,
  detached launch and duplicate exclusion.
- Fresh-controller crash fixtures passed at reservation, decision application,
  terminal receipt before acknowledgment, acknowledgment, review submission,
  finding disposition, validation evidence and run completion. The terminal-receipt
  recovery also deletes `record.json` and reconstructs from SQLite. Repeating
  recovery asserts no additional worker launches.
- `node omp/commands.test.ts`: passed, including sequential gate ordering,
  real exit 23 propagation, missing-executable failure, signal failure and
  child-only `TMPDIR=/tmp`.
- Intermediate full `bun omp/validate.ts` runs failed and correctly stopped before
  later gates: initially a worker-environment fixture issue/Node strip-only syntax,
  then legacy smoke fixtures encountered an unnecessary supervision query during
  interrupted setup. Those issues were corrected; focused `smoke` and
  `smoke-retry` subsequently passed. These failed runs are not reported as passes.

A completed full gate subsequently returned **exit 0**: 118 Rust unit tests,
13 Rust integration tests, 28 Bun smoke scenarios, and all three Node gates passed.
This preceded the final adoption-decline guard correction. Its new focused
`reasoning-adopt-decline` coordinator/Git regression also passed; the complete
gate is rerun on the resulting delivered SHA, with that result in the final report.

The final delivery report records the final gate exit and delivered SHA. A local
pass is supporting evidence, not independent review or controller acceptance.
Tesselate must run `bun omp/validate.ts` on the delivered integration SHA.

## Historical Contract Notice

The round-one results below concern the earlier custom-protocol implementation.
Its stock-harness blockers were real at that time, but are not requirements on
Freehand under the [revised target](reasoning-supervisor-spec.md). The
[migration audit](reasoning-supervisor-migration.md) and current acceptance map
separate retained history from stock-interface evidence. This document does not
retroactively certify later changes or installed harnesses.

## Capability And Coverage Limits At Round 1

- Offline `freehand --help` was inspected. It documents JSON execution/resume,
  not startup acknowledgment, live injection or restricted artifact retrieval.
  No provider call was made. Stock-adapter supervision is explicitly blocked;
  fake-adapter success does not establish installed-harness support.
- No shared app, engine, Redis, paid model, live workflow, browser/game test,
  credential-content inspection, installed runtime change, push or merge was
  performed. Isolated coordinator/Git/MCP fixtures use temporary local state.
- Unknown/unprovable process state is blocked, not killed/adopted by bare PID.
  General destructive recovery, budget increases, and policy/verification changes
  require separate authority and are not inferred from a product preview.
- Behavioral resolution currently requires controller-recorded fail-before and
  pass-after evidence with the approved verification command. An infeasible
  reproduction remains blocked for a real authorized verification alternative;
  the generic policy-authorized alternative editor is not implemented.
- Editorial reconciliation conservatively requests fresh attempts/review/checks
  rather than automatically reusing evidence. External notification transports
  and aggregate dashboards are not added; durable questions/milestones/status
  remain available. Provider metering is excluded, not deferred.


## Direct Recovery Follow-Up

The stopped round-two worker checkout and its uncommitted patch were preserved.
The human explicitly requested direct fixing without Tesselate orchestration.
Follow-up work therefore uses ordinary Git edits and local test commands; the
stopped run has not been resumed. Test fixtures exercise isolated coordinator/Git
instances with fake harnesses, not a live model workflow.

The retained corrections plus direct fixes address run-wide Stop dispatch,
legacy verification preservation, validation execution recovery, newly authored
regression payloads, per-group cross-round resolution, immutable reservation and
terminal replay, and authoritative public detached launch decisions. Additional
regressions cover stricter project review policy, public recovery-data redaction,
MCP review-field parity, amendment/validation races, expired pre-spawn intents,
and cross-manager/fork-safe workspace creation.

Initial direct validation exposed a wrong final-ack assertion for a failed
attempt and a broken legacy fake CLI UUID function. These were corrected rather
than deleting the affected checks. Parallel Rust tests also exposed workspace
creation and inherited-descriptor lock races; both now have regression coverage.
Failed/interrupted runs are not acceptance evidence.

`bun omp/validate.ts` remains the full gate. The current acceptance map is
[reasoning-supervisor-acceptance.md](reasoning-supervisor-acceptance.md). Final
executed counts/results are reported in the delivery message; this document does
not invent a pass for a still-running gate or reuse the round-one SHA as approval
of subsequent changes. The original reviewers have not reviewed the direct fixes.
