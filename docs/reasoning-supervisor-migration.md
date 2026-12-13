# Stock-Harness Migration Audit

This records the dispositions required by supervision specification section
12.1. Paths and symbols identify the evaluated occurrences even when line
numbers move. Scope is Tesselate only: no Freehand runtime change, installed-skill
refresh, live orchestration run, or paid model execution is part of this work.

| Location / Occurrence | Classification | Disposition And Rationale | Replacement / Verification |
| --- | --- | --- | --- |
| `README.md`, Reasoning Supervision protocol-capable requirement | Current-behavior documentation | Refactor: no longer describe custom protocols as prerequisites. | Stock-interface contract and trust/evidence caveats; documentation link checks. |
| `README.md`, steering availability/result description | Current-behavior documentation | Refactor: distinguish future guidance, cancellation, and legacy queued-only behavior. | `stock-guidance`, `stock-cancel`. |
| `docs/retrospectives/bitwars-client-input-action-mapping.md`, polling, live session affinity, and claimed `tesselate_check_messages` | Historical proposals and implementation claims | Keep with an explicit historical/superseded notice. They explain the failure; they must not promise actual tools or concurrent live resume. | Link to current spec; retained text is labeled at the document's start. |
| `docs/reasoning-supervisor-validation.md`, round-one capability limits | Historical validation | Keep with historical-contract notice. Do not rewrite prior failures into later success. | Current acceptance evidence is separate. |
| `docs/reasoning-supervisor.md`, capability markers/blocker table and external-harness deliverable | Superseded usage contract | Refactor: replace with stock execution, receipt distinctions, trust limits, and recovery semantics. | Controller and service-free smoke gates; no installed-runtime proof claimed. |
| `docs/reasoning-supervisor-acceptance.md`, custom-protocol evidence and pending claims | Coverage assertions | Refactor: identify stock tests, preserve useful existing coverage, and name remaining evidence limits. | Named scenarios and Rust tests, not relabeled legacy passes. |
| `freehand/SKILL.md`, start and steer | Operator prompts | Refactor: stock interfaces, honest future guidance, cancellation/retry, no invented tools. Keep driver-authored squad guidance. | `stock-guidance`, `stock-cancel`, `stock-squad`; prompt assertions. |
| `omp/tesselate.ts`, `adapterCapabilities` and help-output marker checks | Executable mandatory protocol | Remove: custom help advertisements provide no useful baseline guarantee. | All supervision fixtures advertise ordinary help only. |
| `omp/tesselate.ts`, supervisor/coder/reviewer capability launch blockers | Executable mandatory protocol | Remove old blockers; refactor acceptance rather than merely deleting protection. | Rust prompt binding, observed launch, model acknowledgment, terminal and candidate gates. |
| `omp/tesselate.ts`, runner startup/live-control event parser, stdin injection, soft-control timer and outbox | Unsupported runtime mechanism | Remove from new runner; stock worker input is a single prompt. | Prompt soft budgets, hard deadlines, and runner-owned cancellation; `reasoning-soft`, `reasoning-timeout`, `stock-cancel`. |
| `omp/tesselate.ts`, result finalization and historical receipt types | Current and legacy evidence | Refactor new attempts; keep legacy startup interpretation and receipt shape. Never mint a startup event from a final echo. | `reasoning-final-only`, missing/mismatched ack tests, Rust legacy compatibility test. |
| `omp/tesselate.ts`, `steerRun` unsupported injection invalidating current result | Superseded delivery rule | Refactor: explicitly carry advisory controls to task guidance, without altering the frozen prompt or current eligibility. Stop requests cancellation, not live delivery. | `stock-guidance`, `stock-cancel`; Rust guidance/scoping test. |
| `omp/tesselate.ts`, `workerTools` comment and `workerToolPrompt` | Accurate stock limitation | Keep: tools are not injected; current workers must not search for an invented message tool. | New delivery semantics are described separately. |
| `omp/tesselate.ts`, `workflowStatus` adapter-protocol-required string | Runtime status | Refactor: report prompt-bound / launch-observed / model-acknowledged evidence; legacy startup is optional historical evidence. | `reasoning-public-status`, stock prompt assertions. |
| `omp/tesselate.ts`, before-review and passing-review checkpoints | Redundant reasoning | Remove model calls for deterministic review dispatch and all-pass rounds; retain semantic preimplementation, correction, escalation, and readiness assessment. | `reasoning-happy-path` call/checkpoint assertions and `reasoning` correction coverage. |
| `src/coordination/supervision.rs`, submission/completion startup requirement | Executable acceptance rule | Refactor: stock prompt binding plus launch evidence, or unchanged legacy startup evidence; matching model acknowledgment and terminal success still required. | `stock_prompt_launch_and_model_ack_are_distinct_from_legacy_startup`; existing completion and policy tests. |
| `src/coordination/supervision.rs`, Queue/CarryForward and reviewer delivery | Delivery and scheduling policy | Refactor: stock advisory guidance does not block frozen current delivery; carry-forward is an explicit event; stop remains scoped/blocking. Reviewer dispatch requires captured in-review candidate and transactional task fence. | Rust guidance/scoping tests; serial/parallel review and higher-review-policy smoke cases. |
| `src/coordination/supervision/authority.rs`, Startup command, defaulted state, and receipt errors | Persistence and legacy API compatibility | Keep legacy interpretation; add immutable BindPrompt/ObserveLaunch evidence with hash, manifest, revision, and attempt checks. | Legacy deserialization test, mismatched/immutable prompt tests, crash/replay suites. |
| `omp/tesselate.test.ts`, fake OMP and Freehand markers/startup/control events | Obsolete test transport | Remove synthetic protocols; use ordinary help and terminal outputs for all updated fixtures. | `reasoning-detached`, final-only, soft-budget and full supervision suite. |
| `omp/tesselate.test.ts`, successful-delivery startup assertions | Old test expectation | Refactor: assert prompt/launch/model-ack evidence and absence of startup certification. | Happy-path and crash-recovery assertions. |
| `omp/tesselate.test.ts`, final-only rejection | Superseded negative test | Refactor into ordinary terminal-result success without runtime startup. Keep scenario name for history/tooling continuity. | `reasoning-final-only`. |
| `omp/tesselate.test.ts`, missing-ack and soft-control tests | Useful protection with obsolete mechanism | Refactor: preserve model-ack rejection and bounded recovery; soft budget comes from initial prompt, not injected control acknowledgment. | `reasoning-missing-ack`, `stock-mismatched-ack`, `reasoning-soft`. |
| `freehand/smoke.py`, legacy retries and human status assertions | Standalone fixture predating Driver retry enforcement | Refactor the fixture, not authority: attach Driver, reject unapproved retry, fail each advisory once within its two-attempt budget, and assert the public human-approval packet. | `python3 freehand/smoke.py` passes without model calls or installed-runtime changes. |
| `omp/run-tests.ts`, scenario registrations | Test wiring | Keep useful legacy names, register new stock cases, and run them through the same deterministic gate. | Full runner includes all registered scenarios. |
| `src/coordination/supervision/tests.rs`, Startup-dependent instruction-scoping test | Legacy compatibility and useful scoping | Keep as explicitly legacy coverage; add separate stock-contract tests instead of weakening original receipt history. | New stock evidence, guidance/carry-forward, and legacy compatibility tests. |

## Compatibility And Limits

New delivery evidence uses defaulted optional fields; old persisted deliveries
still require their original startup observation. Existing event/receipt names
remain readable. No migration backfills missing receipts or grants new authority.
A terminal attempt's identity/deadline is immutable; interrupted work contributes
no pass and requires a recorded Driver retry before a replacement. Unknown
process state still blocks rather than signalling a reused PID.

Current execution creates fresh sessions; it does not expose session resume, so
it does not introduce concurrent resume into a live session. Required enforced
isolation is outside this same-user cooperating-agent mode. A real installed
stock-harness smoke and controlled model-time comparison remain separate evidence
requirements, not successful outcomes inferred from deterministic fixtures.

Repeat searches must account for remaining startup/protocol references in this
audit, the approved spec, historical documentation, legacy compatibility fields,
and their tests. None is a mandatory modified-harness dependency for new runs.


## Local Verification Evidence

The agreed specification was committed as `fb3ee21` before implementation.
A final-source isolated pass completed all 57 registered checks: build, Rust
suite (129 unit and 13 integration tests), 52 smoke scenarios, and three Node
policy/state/provisioning scripts. Every check exited zero. The snapshot stayed
byte-identical for that pass (local source fingerprint, not a Git commit):

```text
54b17b0b2f63343677a37478df462593b50dba1d973251dce5917fa235e8baa5
```

Only the separately rerun standalone bridge fixture changed after that snapshot;
reconstructing its prior bytes reproduced the same fingerprint for all other
files. The updated `python3 freehand/smoke.py` then passed. Subsequent audit and
validation-note edits are documentation only. No live Tesselate workflow,
external Freehand code change, installed-skill refresh, paid-model smoke,
independent model review, or controlled production timing comparison is claimed.
The sequential `bun omp/validate.ts` gate also completed with exit 0: build, Rust,
all 52 registered smoke scenarios, and all three Node gates passed. Its local log
is `/tmp/tesselate-stock-validation/final.log`; the independent per-check report
is `/tmp/tesselate-stock-validation/isolated/results.json`. Intermediate
failed/interrupted development passes are not acceptance evidence.
