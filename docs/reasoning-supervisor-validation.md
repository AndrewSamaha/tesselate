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

## Capability And Coverage Limits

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
