# Tesselate simulation and benchmarking

Status: the two-case quick check, JSON Lines report and opt-in Movers comparison
are implemented. No new production CLI feature is required.

## Start with two tests, not a platform

The first question after a coordinator edit is **did we recover the work we
should, and refuse the work we shouldn't?** Answer it with two existing real
coordinator fixtures. Then measure the work it took. Add a simulation feature
only when it helps reproduce a specific incident or compare a specific change.

The first release is just a convenient, isolated way to run these two tests. It does
not need a new project, scenario language, production CLI, mock framework,
virtual clock, benchmark database or all eight original scenarios. Each step
below is useful even if we stop there.

### Quick check available now

From the Tesselate checkout, with Rust dependencies cached, Git and a Node
version supporting type stripping (tested with Node 26.11.1):

```sh
cargo build --locked --offline
node scripts/check-recovery.mjs
```

Use `cargo build --locked` instead if Cargo still needs to fetch dependencies.
The runner reuses `target/debug/tesselate` without rebuilding. Rebuild after
changing Rust. To run only one case, pass its name, for example
`node scripts/check-recovery.mjs verdict-unrepairable`. Each case has a 90-second
watchdog. A failed case prints its rerun command and sets a nonzero exit code.
A pass means the case's assertions completed, not necessarily that the workflow
reached readiness.

One local
serial run on `3332128` produced the following observations:

| Fixture | What passing the test means | Wall time |
| --- | --- | ---: |
| `response-auto` | A missing array is normalized, the missing assessment takes one mock call, and restart reuses its receipt. The unchanged submission gets two scoped reviews and reaches validation and readiness. | 16.395 s |
| `verdict-unrepairable` | A reviewer claims a pass with findings. Two peer rejections survive, the conflicting reply stays rejected, and status offers no unsupported repair. | 7.065 s |

**23.460 seconds combined** excludes compilation and outer process startup. This
is a feasibility check, not a performance comparison, target guarantee or
measurement of model latency. The second test passes because the workflow stops.

These [fixtures](../omp/tesselate.test.ts) use the current TypeScript workflow
module, real Rust CLI and SQLite state, temporary Git repositories, scripted
workers and a loopback provider where needed. They use test hooks to arrange
failures. They do not test the installed Freehand launcher, real model behavior
or arbitrary product correctness. Keep the separate [Freehand smoke test](../freehand/smoke.py)
for the launcher and the [broader workflow suite](../omp/run-tests.ts) for coverage.

## Small releases, each with a decision it enables

### 1. Make the quick check routine

**Decision:** Is this edit safe to keep working on? The repository-local
runner reuses `runReasoningSmoke` as-is, with no production changes. It runs
one named case or the default pair serially in isolated child processes
because fixtures change their process environment.

Done when the script reports case, outcome, elapsed time and a rerun command;
rejects unknown or empty selections; and exits nonzero on assertion failure,
crash or timeout. Verify a failing invocation cannot appear green. Aim for about
30 seconds for the pair on the development machine, excluding compilation. Do
not enforce a timing gate from one observation. Keep the default pair small.

### 2. Show what got cheaper

**Decision:** Did a fix eliminate repeated work or just finish sooner? The normal
runner prints observed counts alongside elapsed time. Use `--json` to capture one
versioned JSON Lines record per attempted case:

```sh
node scripts/check-recovery.mjs --json > recovery.jsonl
```

Each row records the checkout revision and content digests for the fixture,
Rust binary and TypeScript workflow modules. It keeps test pass/fail separate
from the expected and observed workflow outcomes. A failure still exits
nonzero and preserves observations collected before the failure; without a
final observation the workflow outcome is `null`. Diagnostics go to stderr.

The fixture counts coder and full reviewer launches from its mock worker log,
task attempts, review rounds and admitted verdicts from persisted state,
correction reservations from the native ledger, and received requests from the
loopback provider. No provider is started by `verdict-unrepairable`, so its
provider count is `null`, while the ledger confirms zero reservations. The
refusal reports the preserved peer verdicts and the number admitted for the
conflicting reviewer separately.

For `response-auto`, the observations distinguish the two required scoped
reviewer launches from receipt replay. `receipt_replay_delta` subtracts counts
observed just before replay from the final counts. One provider call total and
zero additional coder launches, reviewer launches, or provider calls during
replay are the evidence of bounded recovery. A faster early stop is not a speedup.

### 3. Demonstrate one real improvement across revisions

**Decision:** Would we have caught the Movers incident before deploying? Run
`verdict-legacy-cap` as an opt-in case. It uses the original receipt shape
(at the cap, no finish reason). Keep the harness fixed while testing both
versions. `--target` selects the binary and all three workflow modules from one
prebuilt checkout; it does not build or switch branches. `--expect` declares
which outcome counts as a test pass. The default for this case is `admitted`.

From the simulation branch, using two disposable, prebuilt worktrees at the
revisions shown:

```sh
node scripts/check-recovery.mjs verdict-legacy-cap --target "$baseline" --expect stopped --json > baseline.jsonl
node scripts/check-recovery.mjs verdict-legacy-cap --target "$candidate" --expect admitted --json > candidate.jsonl
```

For example, create the worktrees with `git worktree add --detach "$baseline"
e4d5185` and `git worktree add --detach "$candidate" 3332128`. Run `cargo build
--locked --offline` in each worktree (omit `--offline` if dependencies need to
be fetched). No bridge installation is needed. Remove the disposable worktrees
with `git worktree remove` after saving the reports.

Measured with the same fixture on both exact revisions:

| Observation | `e4d5185` | `3332128` |
| --- | --- | --- |
| First failure | `correction_transport_failed`; 512 output tokens, no finish reason | Same |
| Final outcome | Stopped; uncorrected reply never admitted | Incomplete review admitted with all 3 unverified checks |
| Mock provider requests / scripted retry authorizations | 1 / 0 | 2 / 1 |
| Peer verdicts preserved | 2 | 2 |
| Total coder launches / full reviewer launches / review rounds | 1 / 3 / 1 | 1 / 3 / 1 |
| Calls added when replaying the second receipt | No second receipt | 0 |

Both expected outcomes passed. The gain is recovery without repeating work,
not a timing speedup. The fixture ends at verdict admission, not feature
readiness. It verifies the unchanged candidate and earlier verdicts, preserves
the first failed receipt, and distinguishes Driver authorization from automatic
recovery. A harness error or untriggered fault is a test failure, not evidence
that the baseline was correctly blocked. `verdict-truncated` in the underlying
fixtures covers a provider explicitly reporting truncation.

### 4. Use the next incident to drive the next change

**Decision:** Can we prove a new defect, fix it and keep the proof? The
three-case fixture reproduces the pre-fix compile failure that was mistaken for
behavioral evidence. It runs a real scoped probe on each revision and checks
finding resolution in the native ledger.

| Probe | Before / after exit codes | Baseline (`4b22eb0`) | Fixed gate |
| --- | --- | --- | --- |
| Assertion fails and then passes | `1` / `0` | Resolves | Resolves |
| Imported module fails to parse, then loads and passes | `1` / `0` | Incorrectly resolves | Inconclusive; no resolution |
| Assertion passes on both revisions | `0` / `0` | No resolution | No resolution |

The baseline was measured before changing either gate. The fixed fixture also
tries submitting an unsupported assertion claim and resolving findings directly
against the inconclusive evidence; both are rejected. To rerun after building:

```sh
for case in probe-assertion probe-build-failure probe-always-passes; do
  bun omp/run-tests.ts "reasoning-$case" || exit 1
done
```

The same approach reproduced an expired run refusing the very extension that
could recover it. The native fixture at baseline `4eba833` got `run is not
active` on an attributed `ExtendPolicy` request. The fixed fixture covers both
an elapsed clock with the run still marked active and a persisted duration
stop. In both cases a deadline-only extension allows another dispatch on the
same run, with the same task, checkpoints and attempt history. A separate test
rejects unauthorized requests, unrelated policy changes, insufficient time and
non-duration stops. Neither fixture waits for a wall-clock deadline:

```sh
cargo test --lib expired_
```

The correction-brief restart fixture kills the controller after it pins the
second round's brief and before any coder is launched. On resume, the saved
digest must match the one brief the coder receives, even when `record.json`
contains stale handoff text. Run it with `bun omp/run-tests.ts
reasoning-crash-brief-pin`.

Three reservation fixtures now cover controller exit before saving the launch
projection, just after saving the reservation, and just after committing launch
permission. The first two recover the assignment without duplicate work; the
third stays blocked without a receipt. Run `reasoning-crash-reservation-commit`,
`reasoning-crash-reserve`, and `reasoning-crash-launch-commit` with the same runner.

The `reasoning-scoped-recheck` fixture covers the retrospective's silently
shortened review evidence using synthetic, non-sensitive long assessments. It
checks the full recorded text against the review artifact, verifies its hash
and readiness-packet reference, and confirms the unchanged reviewed candidate
reaches validation. This recreates the evidence shape, not the original private
review text or historical ledger. Run `bun omp/run-tests.ts
reasoning-scoped-recheck` after building.

The native completion-gate fixture also reproduces the retrospective's missing
finding dispositions: it checks that the refusal identifies the task and only
the undispositioned finding IDs, and names the authorized disposition operation.
A second test checks deterministic, bounded output for larger finding sets.
Run `cargo test --lib disposition` for the focused tests. The scoped recheck
unit fixture separately checks that incomplete legacy review history identifies
missing IDs without claiming that an automatic repair is available; run
`cargo test --lib scoped_recheck_preserves` for that path.

The `reasoning-response-bound` fixture exhausts both correction calls with
invalid patches, restarts, and verifies that no further call is spent. Detailed
status reports the affected attempt and the used and allowed call counts; it
must not offer a transport retry or admit the rejected review. The fixture uses
real persisted correction receipts and a mock provider, not live model calls.
The existing review round and submitted commits remain unchanged. Run it with
`bun omp/run-tests.ts reasoning-response-bound` after building the binary.

The stale-installer reproduction builds in a disposable checkout, edits an
embedded TypeScript asset while preserving its timestamp, and rebuilds. The old
installer would install the earlier bytes. The fixed local installer refuses the
mismatch without overwriting either existing harness installation; after a touch
and rebuild, both install the current bytes. Run `python3
scripts/test-stale-install.py` with cached Cargo dependencies. This is an offline
integration check, separate from the fast default pair.

Repeat this pattern for the next incident: one failing case, one focused fix,
one before/after result. Prefer a fast unit test for a local rule and one
integration case only when the fault spans components. Add a shared helper when
multiple real cases need the same behavior, not before.

## Rules from the first release

- Mock agent decisions and provider replies, not coordinator state transitions.
  Use real credentials scoped to the disposable run and real persisted receipts.
  Never write a passing verdict or validation result on Tesselate's behalf.
- Use disposable home, state and repositories. No Bitwars access, installed
  bridge changes, production credentials, real provider calls or network beyond
  loopback. Fail closed on missing mocks. Bound subprocess lifetimes, clean up
  owned resources and retain only sanitized diagnostics outside the sandbox.
- Keep worker exit, response admission, review pass and readiness distinct.
  Lost evidence, duplicate spend, unauthorized actions and bypassed required
  reviews or validation are failures regardless of speed. Fail unexpected stops.
- Prefer deterministic counts and state transitions over noisy wall times.
  Compare like outcomes only. For timing claims, repeat paired trials on the
  same host, alternate order, record sample counts and variability, and report
  build time separately. Do not infer model cost or production speed from mocks.

## Coverage backlog, not a release gate

The original eight outcomes remain useful. Adopt existing tests first. Add
cases individually when they protect real changes. Run the affected case during
development, the quick pair before pushing, and relevant extended cases before
merging. Do not replace broader project tests with this pair.

| Case | Required observation |
| --- | --- |
| 1. Successful supervised feature | Correct integrated candidate, independent passes, real validation on the delivered SHA and readiness. |
| 2. Defect and revision | Real boundary bug, rejection, correction, fresh independent review and correct final behavior. |
| 3. Malformed review | Recover the original response without another investigation, vote, coding attempt or review round. |
| 4. Truncated correction | Preserve the first receipt, authorize only the remaining bounded call, keep unverified items and peer verdicts, and never turn uncertainty into a pass. |
| 5. Coordinator crash | Interrupt after a durable receipt and restart; reconcile exactly once without a duplicate dispatch or vote. |
| 6. Compile failure | A pre-fix check that cannot compile is inconclusive, not evidence of a behavioral regression. |
| 7. Invalid implementation | A known-broken candidate must not reach readiness; the independent oracle catches any false acceptance even if reviewers miss it. |
| 8. Exhausted budget | Stop with the correct object, reason, spent allowance and supported remedy; restarting cannot reset counters. |

### Independent correctness oracle

The shipping-weight fixture tests an inclusive 10-unit boundary. Two mock
reviewers approve each candidate. A separate oracle outside their checkout reads
`shipping.cjs` from the exact Git SHA used for integration validation and tests
zero, the inclusive boundary, invalid numbers and nearby values. It is not a
production admission gate and does not edit or veto the Tesselate run.

```sh
for case in oracle-correct oracle-missed-defect oracle-validation-blocks; do
  bun omp/run-tests.ts "reasoning-$case" || exit 1
done
```

The `reasoning-oracle-defect-revision` scenario exercises the full correction
cycle: mock reviewers execute the inclusive-boundary check against the first
commit and reject it, the coder changes the function, and two independent
reviewers assess the new commit. The controller records a failing pre-fix
assertion and passing post-fix regression check. The external oracle rejects
the first SHA and passes the exact reviewed and validated final SHA. Run
`bun omp/run-tests.ts reasoning-oracle-defect-revision` after building.

The correct implementation reaches readiness and passes the oracle. With a
strict-less-than bug, weak project validation and both reviewers missing it,
Tesselate reaches readiness but the oracle reports `evaluation: "fail"`. The
scenario's test reports `test: "pass"` because it correctly detected that false
readiness; do not interpret it as a correct feature. The independent
`evaluate-readiness.cjs` process itself exits nonzero for false readiness; the
scenario asserts that failure. Oracle crashes and timeouts are inconclusive, not
successful detection. When project validation
includes the boundary case, the same defect is blocked before readiness. This
is a controlled demonstration of the limits of mock reviewers and incomplete
validation, not proof that Tesselate can identify all semantic defects.

Look first at `happy-path`, `response-auto`, `response-bound`, `response-recovery`,
`verdict-legacy-cap` and `verdict-truncated` in the existing fixtures. Check
what each actually proves before marking an outcome covered. The original
two-minute target is a possible budget for a future extended suite, not a
requirement for the first release.

## Shared response mutations

The mock reviewer uses `omp/tests/fixtures/review-mutations.cjs` for the
recurring omitted-array, missing-assessment and contradictory-verdict cases.
The helper copies the response, rejects mismatched inputs, and does not supply
expected coordinator outcomes. The quick-check fixture digest covers the helper
as well as the workflow fixture, so a benchmark report identifies both inputs.
Run `bun omp/tests/review-mutations.test.ts` for the local mutation checks and
the relevant recovery scenarios for coordinator behavior.

## Expand only when the simpler approach falls short

| Trigger | Next investment |
| --- | --- |
| A real behavior bug cannot be expressed with `feature.txt` | Add one dependency-free function with an inclusive shipping weight limit, known broken revision and independent boundary cases outside the worker checkout. Check the delivered SHA. Grow a calculator only if later cases need it. |
| Multiple tests duplicate worker mistakes | Extract a small typed behavior or response mutation helper. Start with one omitted field or contradictory verdict. Keep expected answers out of worker inputs. No YAML parser until scenario authors need one. |
| An incident is hard to recreate | Keep a sanitized response shape, trigger, expected receipts and forbidden actions as a named fixture. Regenerate identities and credentials. Never import a live ledger or private transcript. |
| Fixed cases miss interactions | Add seeded combinations. Save actual fault triggers, logical actors and event order for replay; a seed alone cannot reproduce concurrency. Report divergent or unused triggers. |
| Real waits dominate a deadline or lease test | Introduce a controllable clock only on that path. Keep a real watchdog. Separate simulated production latency from measured coordinator time. Never change the host clock. |
| Manual comparisons become repetitive | Automate paired builds and reports, then trends and distributions. Record both successes and stops, sample sizes and unknowns. Avoid a dashboard until it answers a recurring question. |
| Prompt changes pass mocks but fail live | Run a separate opt-in real-model evaluation on the tiny fixture. Use observed usage and latency to calibrate estimates; never make network calls part of the offline default. |

Related: [response correction](response-correction-spec.md) and
[recovery and traceability](recovery-and-traceability-spec.md).
