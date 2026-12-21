# Tesselate simulation and benchmarking

Status: the two-case quick check, schema-v2 JSON Lines report, opt-in
eleven-group extended selection, opt-in Movers comparison and paired
baseline/candidate comparison are implemented. The only production CLI addition
is `call --params-file`, which carries paths for packets too large for one
`argv` entry; it is exercised by the continuous run.

## Start with two tests, not a platform

The first question after a coordinator edit is **did we recover the work we
should, and refuse the work we shouldn't?** Answer it with two existing real
coordinator fixtures. Then measure the work it took. Add a simulation feature
only when it helps reproduce a specific incident or compare a specific change.

The default remains a convenient, isolated way to run these two tests. The
original eight outcomes plus the checkpoint-overflow regression are available as
an opt-in extended selection below; they do not need a new project, scenario
language, production CLI, mock framework, virtual clock or benchmark database.

### Quick check available now

From the Tesselate checkout, with Rust dependencies cached, Git, a Node version
supporting type stripping (`--experimental-strip-types`, tested with Node
24.10.0 and 26.11.1) and Bun (the fixtures launch controller scripts with it,
tested with 1.5.0):

```sh
cargo build --locked --offline
node scripts/check-recovery.mjs
```

Use `cargo build --locked` instead if Cargo still needs to fetch dependencies.
The runner reuses `target/debug/tesselate` without rebuilding. Rebuild after
changing Rust. To run only one registered case, pass its name, for example
`node scripts/check-recovery.mjs verdict-unrepairable`. Each case has a 90-second
watchdog. A failed case prints its rerun command and sets a nonzero exit code.
A pass means the fixture assertions and the case's required observations
completed, not necessarily that the workflow reached readiness.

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

### Focused harness check: attempt-clock reminders

The reminder policy and both stock delivery paths have a focused, isolated
check that needs no live model or credentials:

```sh
cargo build --locked --offline
node scripts/check-deadline-reminders.mjs
node scripts/check-deadline-reminders.mjs omp
```

It runs the policy and cadence cases, the Freehand wrapper against a real local
`bash`, and a headless OMP process against a loopback Chat Completions provider.
The stock Freehand case runs a real `freehand -p` process against the same
kind of loopback provider. Either model-visible case is skipped when its stock
harness (`omp` or Freehand 0.1.4) is not installed; the policy and wrapper cases
always run. Each check inspects what the next provider request receives, not a
wrapper log. This is a harness check, not a coordinator recovery case; for #45 it
is the reminder opportunity before timeout, and it does not assert that a live
model obeys a note or that incomplete work becomes complete.

### Extended eleven-group selection

`--extended` runs the eleven groups below. No argument still runs only the
quick pair. Each row maps to a stable group and every constituent case is
reported separately, so one failing crash variant cannot hide behind a passing
sibling.

```sh
node scripts/check-recovery.mjs --extended
node scripts/check-recovery.mjs --extended crash-recovery
node scripts/check-recovery.mjs --extended --json > recovery-extended.jsonl
```

| Group | Outcome | Cases | Required evidence |
| --- | --- | --- | --- |
| `successful-feature` | Successful supervised feature | `oracle-correct` | Two independent reviewer passes, passing validation and a passing independent oracle all name the delivered SHA; readiness is applied. |
| `defect-and-revision` | Defect and revision | `oracle-defect-revision` | Initial rejections with the boundary finding, failing pre-fix and passing post-fix assertions, two fresh passes in a second round, correct final SHA and a passing oracle. |
| `malformed-review` | Malformed review | `response-auto` | The original submission is recovered with one bounded provider call; replay adds no coder launch, coding attempt, reviewer launch, review round or provider call. |
| `truncated-correction` | Truncated correction | `verdict-truncated` | The first receipt and both peer verdicts survive, one bounded retry is authorized, all three unverified checks remain, and the incomplete verdict never passes. |
| `crash-recovery` | Coordinator crash | `crash-review`, `crash-disposition`, `crash-correction-dispatch` | The injected fault fires; each round has one coder launch and two reviewer launches, with exactly one persisted vote per reviewer per round; a second resume preserves launches, votes, task attempts, correction reservations and receipts, and applied actions and acknowledgments. |
| `compile-failure` | Compile failure | `probe-build-failure`, `probe-assertion` | A real build error is inconclusive and resolves no finding even though the post-fix assertion passes; the assertion control does resolve its finding. |
| `invalid-implementation` | Invalid implementation | `oracle-missed-defect`, `oracle-validation-blocks` | The first detects false readiness with a clean nonzero oracle exit rather than a crash; the second blocks validation before readiness and the oracle confirms correct blocking. |
| `exhausted-budget` | Exhausted budget | `response-bound` | The stop identifies the affected attempt and `correction_calls_exhausted`, reports 2 of 2 calls spent and no remaining call, offers no remedy or retry candidate, and restarting spends nothing more. |
| `checkpoint-overflow` | Checkpoint overflow | `movers-checkpoint-overflow` | The pre-fix packet crosses the native 32 KiB boundary; the fixed packet keeps every verdict, reviewer, finding ID, severity, location and disposition, retrieves the decisive prose from a hash-verified artifact, resumes without a new coder, reviewer, vote, round, correction action or allowance, and replays without a duplicate action. |
| `timeout-handoff` | Two-timeout handoff | `timeout-handoff` | The first coder leaves uncommitted work and times out; the second clears its checkout and times out; the third restores the first attempt from a private salvage ref. Reviewers time out once with an explicit partial and once without; only successful retries vote. Replay launches and restores nothing. |
| `bitwars-scale` | Continuous Bitwars-scale run | `bitwars-scale` | One run ID covers the oversized rejection and corrected multi-stage start, five Foundation rounds and 23 findings, a stalled coder with a bounded retry, a controlled clock expiry and deadline-only extension, a scoped recheck of five unchanged findings, the Movers 16-entry incident with a durable-admission restart, a real revision, fresh passes, readiness and an independent oracle. The final observation carries a sanitized stage trace. |

The runner starts every case in its own child process with a disposable `HOME`,
`TMPDIR` and XDG directories, system Git configuration disabled, a bounded
watchdog (90 seconds per case; 150 seconds for the continuous run) and
process-group cleanup. The fixtures create their own temporary Git
repositories, state, credentials and loopback providers. Installed bridges, live
credentials and real projects are never used. Each case must emit a final
structured observation; the runner checks the required fields above and fails on
missing prerequisites, untriggered faults, crashes, timeouts, unexpected
outcomes or a skipped assertion. `--json` keeps one JSON Lines record per
attempted case and sends fixture diagnostics to stderr.

A local complete run from this checkout, with the binary built from it:

```text
$ node scripts/check-recovery.mjs --extended
PASS oracle-correct [successful-feature] 3897 ms (done): delivered ae54bd5, oracle pass
PASS oracle-defect-revision [defect-and-revision] 8441 ms (done): first SHA rejected, final e758ccd passed at oracle
PASS response-auto [malformed-review] 11299 ms (finished): 1 mock provider call(s); receipt replay added 0 calls, 0 coder launches and 0 full reviewer launches
PASS verdict-truncated [truncated-correction] 5987 ms (idle): correction_output_truncated, 3 unverified checks retained, no pass
PASS crash-review [crash-recovery] 10035 ms (done): fault fired, one dispatch and vote per reviewer per round, second resume inert
PASS crash-disposition [crash-recovery] 7553 ms (done): fault fired, one dispatch and vote per reviewer per round, second resume inert
PASS crash-correction-dispatch [crash-recovery] 8554 ms (done): fault fired, one dispatch and vote per reviewer per round, second resume inert
PASS probe-build-failure [compile-failure] 7601 ms (coding): before exit 1, after exit 0, 0 resolutions
PASS probe-assertion [compile-failure] 8484 ms (done): assertion control resolved 1 finding
PASS oracle-missed-defect [invalid-implementation] 3833 ms (done): readiness true, oracle detected fail
PASS oracle-validation-blocks [invalid-implementation] 3761 ms (integrating): validation failed, oracle correctly-blocked
PASS response-bound [exhausted-budget] 10411 ms (stopped): attempt a98dd6dc, 2/2 calls spent, 0 remain
PASS bitwars-scale [bitwars-scale] 110010 ms (done): one run: 5 Foundation rounds, 23 findings, 16 Movers entries, delivered b58c4c9
```

The non-terminal phases (`idle`, `coding`, `integrating`) are the expected
observations in those fixtures, not readiness. This run is one sample, not a
wall-time gate or a performance target.

To rerun one constituent case or one group:

```sh
node scripts/check-recovery.mjs crash-review
node scripts/check-recovery.mjs --extended crash-recovery
```

### One continuous Bitwars-scale run

`bitwars-scale` is the integrated acceptance case. One durable run ID carries
every stage; no stage resets state, creates a second run or edits SQLite:

```sh
node scripts/check-recovery.mjs bitwars-scale
node scripts/check-recovery.mjs bitwars-scale --json > bitwars-scale.jsonl
node scripts/check-recovery.mjs --validate-report bitwars-scale.jsonl
```

The state is the same disposable repository, supervisor ledger, review
receipts, budget ledger and candidate history throughout:

1. A 9,000-byte acceptance field is refused with the measured limit and a
   supported remedy; no run, intent or idempotency record exists. The corrected,
   multi-stage Foundation/Movers graph then creates exactly one run.
2. Foundation accumulates five review rounds and 23 findings. Every correction
   is resolved by a before-fix assertion failure and a passing post-fix probe;
   the last round passes without claiming the five newest dispositions.
3. One coder round stalls without progress. The bounded liveness warning fires
   before the real three-second attempt cutoff; an attached Driver queues
   narrower guidance, the timed-out checkout is salvaged, and one human-sourced
   retry continues the same round.
4. A controlled read-side clock boundary expires the run clock. Status names the
   deadline and remedy, a detached Driver cannot extend it, a non-deadline policy
   change is refused, and a one-hour deadline-only extension resumes without
   changing attempts, checkpoints or the specification revision. Durable events
   replay with their actors.
5. A scoped recheck of the five omitted Foundation dispositions reuses the
   unchanged SHA and launches no coder. One reviewer omits a required assessment;
   exactly one bounded provider call supplies it, and all three reviewers confirm
   the dispositions.
6. Movers has three independent rejections with 16 overlapping entries, 23 prior
   Foundation resolutions and a large retained advisory. The third verdict is
   contradictory and its first clarification receipt truncates; one authorized
   remaining call clarifies it, and the two peer rejections survive. The
   correction is admitted durably, the process restarts, and the same action
   dispatches a real revision with three fresh independent passes.
7. Validation, independent review and the independent behavioral oracle all name
   the exact delivered SHA. Every one of the 39 findings has a recorded
   disposition and basis; the 21 scoped or revised findings are independently
   reviewed and the earlier dispositions remain labeled. A second resume is
   inert. Negative controls reject a corrupted candidate and a missing fault
   trigger.

Observed local sample: `done`, five Foundation rounds, 23 Foundation findings,
16 Movers entries with eight overlapping locations, 23 prior resolutions, three
provider calls, and about 110 seconds. The full stage trace, packet sizes and
residual limits are in [the continuous run record](bitwars-scale-run.md).

This case does not prove a live model obeys a prompt, that the Foundation defect
set is exhaustive, or that Bitwars product behavior is correct. The build-failure
rule that a compile error alone cannot resolve a finding remains covered by
`probe-build-failure`; the continuous run's build-failure control is an oracle
negative control, not a second coordinator correction cycle.

### Run any selection against a prebuilt target

`--target <checkout>` accepts the default pair, every individual case, every
extended group, the full extended selection and the Movers case:

```sh
node scripts/check-recovery.mjs --target "$candidate"
node scripts/check-recovery.mjs crash-review --target "$candidate"
node scripts/check-recovery.mjs --extended crash-recovery --target "$candidate"
node scripts/check-recovery.mjs --extended --target "$candidate" --json > candidate.jsonl
```

The target must contain `target/debug/tesselate` and `omp/tesselate.ts`,
`omp/workflow.ts` and `omp/roles.ts`. The runner never builds, switches branches
or edits a checkout. It loads the selected executable and those three modules;
spawned controllers and resumes import the same copied target modules. Worker
scripts, mutation helpers, case definitions and independent oracles stay fixed
in the invoking harness. The target's tests are never imported and installed
bridges are never used.

Prepare disposable, prebuilt checkouts before measuring:

```sh
git worktree add --detach "$baseline" <rev-a>
git worktree add --detach "$candidate" <rev-b>
(cd "$baseline" && cargo build --locked --offline)
(cd "$candidate" && cargo build --locked --offline)
```

The module preflight runs before the first target import in the same disposable
environment as a case: its own temporary working directory, `HOME`, `TMPDIR` and
XDG paths, an allowlisted tool `PATH`, and system Git configuration disabled. It
imports only the selected target's `omp/tesselate.ts`, which loads that
checkout's `workflow.ts` and `roles.ts`, and checks the hooks the selection uses.
Errors are sanitized, the probe is bounded to 15 seconds, and its sandbox and
process group are removed on success, failure, timeout and interruption.

A missing executable, missing module, unloadable module, or missing hook used by
the selected case exits `2` before any case runs. There is no fallback to the
invoking checkout, even when it has the same file, and no such failure can be
reported as a correct workflow refusal.

The preflight environment is an access-narrowing allowlist, not an OS sandbox.
Target modules are ordinary local code running with the caller's user
permissions: they can still open absolute paths, reach the network and spawn
processes. Point `--target` only at checkouts you trust; use an OS-level sandbox
or container for arbitrary untrusted code.

`--json` separates target identity from fixture identity:

| Field | Source |
| --- | --- |
| `revision` | Target checkout `HEAD`. |
| `binary_sha256` | Target `target/debug/tesselate`. |
| `workflow_modules_sha256` | Target `omp/tesselate.ts`, `workflow.ts` and `roles.ts`. |
| `fixture_sha256`, `fixture_files_sha256` | Invoking harness test module, helpers and oracle inputs. |

Running the same case against two targets therefore changes the target fields,
not the fixture digests. A failure to load one target module is a prerequisite
failure and writes no case record.

Unknown or empty selections exit nonzero:

```text
$ node scripts/check-recovery.mjs --extended ''
Unknown extended group "". Groups: successful-feature, defect-and-revision, malformed-review, truncated-correction, crash-recovery, compile-failure, invalid-implementation, exhausted-budget, checkpoint-overflow
```

A failed case prints its reason and an absolute rerun command. This deliberately
wrong expectation on the current binary is a failing invocation:

```text
$ node scripts/check-recovery.mjs verdict-legacy-cap --expect stopped
FAIL verdict-legacy-cap 5104 ms: child exited 1: baseline must not offer a retry
Rerun from the same directory: node '/path/to/tesselate/scripts/check-recovery.mjs' 'verdict-legacy-cap' '--expect' 'stopped'
```

The rerun command reproduces the failure from the same checkout.

## Compare two prebuilt targets in one invocation

`scripts/compare-recovery.mjs` accepts two prebuilt checkouts and one selection,
runs the identical fixtures against each, and writes paired results keyed by
case. It never builds, switches branches or edits either checkout. Each side is
an ordinary `check-recovery` run, so every case still gets its own disposable
sandbox, process group, watchdog and loopback-only dependencies.

```sh
node scripts/compare-recovery.mjs --baseline "$baseline" --candidate "$candidate"
node scripts/compare-recovery.mjs --baseline "$baseline" --candidate "$candidate" crash-review
node scripts/compare-recovery.mjs --baseline "$baseline" --candidate "$candidate" --extended
node scripts/compare-recovery.mjs --baseline "$baseline" --candidate "$candidate" --extended crash-recovery
node scripts/compare-recovery.mjs --baseline "$baseline" --candidate "$candidate" --json > paired.jsonl
node scripts/compare-recovery.mjs --baseline "$baseline" --candidate "$candidate" --out paired.jsonl
```

The default selection is the quick pair. A positional case, `--extended` and
`--extended <group>` mean the same as they do for `check-recovery`. Both
checkouts must already contain `target/debug/tesselate` and the three workflow
modules; missing prerequisites exit `2` before a case runs.

For a known before/after change whose outcomes differ, declare both
expectations explicitly:

```sh
node scripts/compare-recovery.mjs \
  --baseline "$baseline" --candidate "$candidate" verdict-legacy-cap \
  --baseline-expect stopped --candidate-expect admitted --json > movers-paired.jsonl
```

The per-side expectation changes only which workflow outcome counts as a test
pass. Fixture assertions and required observations are unchanged, so the
candidate cannot pass by skipping evidence. `--expect` on `check-recovery` is
now available for any single selected case with the same rule. Without
different per-side expectations, an outcome change is unexpected and fails the
comparison even if one side looks cheaper.

### Paired report

`--json` writes exactly one JSON Lines record per selected case to stdout and
sends the human summary to stderr; `--out` writes the same lines to a file.
Every record is validated before it is printed, including the embedded
schema-v2 side records.

Abridged `verdict-legacy-cap` record:

```json
{
  "schema_version": 1,
  "kind": "recovery-comparison",
  "case": "verdict-legacy-cap",
  "group": null,
  "fixture": "verdict-legacy-cap",
  "fixture_sha256": "d9fc…",
  "fixture_files_sha256": { "omp/tesselate.test.ts": "8b05…", "…": "…" },
  "status": "expected-change",
  "passed": true,
  "identities": {
    "baseline": { "revision": "e4d5185…", "binary_sha256": "d8c6…", "workflow_modules_sha256": "6eea…", "fixture_sha256": "d9fc…", "fixture_files_sha256": { "…": "…" } },
    "candidate": { "revision": "3332128…", "binary_sha256": "6811…", "workflow_modules_sha256": "cdb8…", "fixture_sha256": "d9fc…", "fixture_files_sha256": { "…": "…" } }
  },
  "sides": {
    "baseline": { "path": "…", "command": ["…check-recovery.mjs", "…"], "runs": [{ "exit_code": 0, "signal": null, "error": null, "parse_errors": [] }], "error": null, "parse_errors": [], "trials": ["…full schema-v2 record…"] },
    "candidate": { "path": "…", "command": ["…"], "runs": [{ "exit_code": 0, "signal": null, "error": null, "parse_errors": [] }], "error": null, "parse_errors": [], "trials": ["…full schema-v2 record…"] }
  },
  "rerun": {
    "baseline": ["…node", "…check-recovery.mjs", "verdict-legacy-cap", "--target", "…", "--json", "--expect", "stopped"],
    "candidate": ["…", "--expect", "admitted"],
    "compare": ["…compare-recovery.mjs", "--baseline", "…", "--candidate", "…", "…"]
  },
  "elapsed_ms": 13566,
  "comparison": {
    "outcome": { "baseline": { "expected": "stopped", "observed": "stopped", "passed": true }, "candidate": { "expected": "admitted", "observed": "admitted", "passed": true }, "changed": true, "declared_change": true, "expected_change": true, "unexpected": [] },
    "validation": { "baseline": { "passed": null, "outcome": null }, "candidate": { "passed": null, "outcome": null }, "changed": false, "regression": false, "improvement": false },
    "readiness": { "baseline": { "applied": null }, "candidate": { "applied": null }, "changed": false, "regression": false, "improvement": false },
    "correctness": { "baseline": { "oracle": null, "evaluation": null, "readiness": null, "status": null, "signal": null, "error": null }, "candidate": { "…": null }, "changed": false, "regression": false, "improvement": false, "grade": { "baseline": null, "candidate": null }, "findings": [] },
    "work": {
      "metrics": {
        "coder_launches": { "baseline": 1, "candidate": 1, "delta": 0, "comparable": true, "unknown_side": null },
        "reviewer_launches": { "baseline": 3, "candidate": 3, "delta": 0, "comparable": true, "unknown_side": null },
        "admitted_verdicts": { "baseline": 2, "candidate": 3, "delta": 1, "comparable": true, "unknown_side": null },
        "mock_provider_calls": { "baseline": 1, "candidate": 2, "delta": 1, "comparable": true, "unknown_side": null },
        "…": "…"
      },
      "reduced": [], "increased": ["admitted_verdicts", "correction_reservations", "mock_provider_calls", "scripted_retry_authorizations"],
      "unknown": ["receipt_replay_coder_launches", "…"], "inapplicable": [],
      "pairs": 1,
      "trials": [{ "trial": 1, "metrics": { "…": "…" }, "reduced": [], "increased": ["…"], "unknown": ["…"], "inapplicable": [] }],
      "varied": [], "contradictory": [],
      "same_outcome": false,
      "savings": { "eligible": false, "claimed": false, "reason": "observed outcome changed" }
    }
  },
  "timing": {
    "trials": 1, "order": ["baseline-first"],
    "baseline": { "count": 1, "samples_ms": [5855], "mean_ms": 5855, "median_ms": 5855, "min_ms": 5855, "max_ms": 5855, "range_ms": 0, "stdev_ms": 0 },
    "candidate": { "count": 1, "samples_ms": [6840], "mean_ms": 6840, "median_ms": 6840, "min_ms": 6840, "max_ms": 6840, "range_ms": 0, "stdev_ms": 0 },
    "delta_mean_ms": 985, "delta_median_ms": 985,
    "claim": "descriptive-only", "build_time": "excluded",
    "note": "Per-case child lifetime only; compilation, runner startup and build time are excluded."
  },
  "problems": [],
  "warnings": []
}
```

Full side records remain under `sides.<side>.trials`, so a paired line contains
everything needed to inspect or rerun either side. `rerun` arrays are ready to
execute with the same Node, harness and expectations.

| Field | Meaning |
| --- | --- |
| `status` | `parity`, `expected-change`, `regression` or `invalid`. |
| `passed` | True only for `parity` and `expected-change`. |
| `identities` | Target revision, binary and workflow-module digests, plus the fixed fixture digests. Fixture digests must match across sides. |
| `sides.<side>.runs` | Exit status, signal, report-parse errors and any unexpected records for each trial. |
| `sides.<side>.trials` | Full schema-v2 case records, one per trial. |
| `comparison.outcome` | Expected and observed workflow outcome per side; `changed`, `declared_change`, `expected_change` and `unexpected`. |
| `comparison.validation` | Validation pass/fail and outcome, with `regression` and `improvement`. |
| `comparison.readiness` | Whether the before-readiness checkpoint was applied, with `regression` and `improvement`. |
| `comparison.correctness` | Independent-oracle result and grade per side, plus findings such as false readiness. |
| `comparison.work` | Per-counter totals and deltas across complete trial pairs, per-trial counter evidence, retries, launches, votes, replay/resume deltas, variation, and the savings decision. |
| `timing` | Per-side samples, mean, median, range and standard deviation, order, and the claim label. |
| `problems`, `warnings` | Machine-readable `{code, severity, side, detail}` entries. Fatal problems fail the pair. |

Work counters are `coder_launches`, `reviewer_launches`, `task_attempts`,
`review_rounds`, `admitted_verdicts`, `correction_reservations`,
`mock_provider_calls`, `scripted_retry_authorizations`, `correction_actions`,
`provider_calls_after_restarts`, the receipt-replay deltas and the
second-resume deltas. A counter that is `null` on either side has a `null`
delta and is listed under `unknown`; both sides `null` is listed under
`inapplicable`. Neither is treated as zero. Coverage and readiness remain
separate from the test's `passed` flag.

With repeated trials, `comparison.work` compares the corresponding baseline
and candidate trials in index order; which side ran first never selects the
pair. `pairs` counts complete pairs. `trials` keeps each pair's counter
metrics and its own `reduced`, `increased`, `unknown` and `inapplicable`
lists, so every delta remains inspectable. Top-level counter values are totals
over the paired sample, and their deltas follow from those totals. `varied`
names counters whose per-trial deltas differ (including a known value next to
an unknown one), `increased` names any counter that rose in any trial, and
`contradictory` names counters that fell in some pairs but not in all of them.
These lists and the work verdict do not depend on the order of complete pairs.
A counter is `unknown` when either side is `null` in any pair, and
`inapplicable` only when both sides are `null` in every pair.

### What counts as a regression or a savings claim

The comparator fails closed on incomparable evidence:

- Different `fixture_sha256`, any different `fixture_files_sha256` entry, or a
  different fixture label makes the pair `invalid`.
- Missing, duplicate or unexpected case records, a missing side, unequal trial
  counts, a schema other than v2, a malformed report or a side that cannot
  start makes the pair `invalid`. Exactly one record per selected case per side
  per trial is required. An unexpected record names its side, trial and case,
  stays under `sides.<side>.runs[].unexpected_records`, and never becomes a
  comparison for an unselected case.
- A nonzero side exit is a failure unless it is exit `2` (prerequisite) or exit
  `1` explained by a failing record for a selected case from that side and
  trial. Unselected records cannot explain the exit. Interruption, a short
  requested trial set and any other nonzero exit fail the comparison even when
  the rows that arrived look green. The failing case keeps its own diagnosis,
  and unrelated successful cases are not relabelled as harness failures.
- A harness failure, crash, timeout, fixture assertion failure or unexpected
  workflow stop on either side fails the comparison and keeps whatever side
  evidence arrived. An expected stop that passed its own checks is not a
  harness failure.
- A candidate that loses validation, readiness or independent correctness is a
  `regression`, even when it stopped earlier or used less work.
- An outcome change without different per-side expectations is a `regression`.
- More work for the same outcome is reported as a `work-increase` warning; the
  pair's counters remain available instead of being hidden.

Savings are claimed only when both sides passed, both have final evidence, both
observed the same outcome, every compared counter is known on both sides, at
least one counter decreased, and none increased. With repeated trials the same
rule applies to every complete pair: each paired trial must have both sides
passed and final and observe the same outcome; every compared counter must be
known on both sides in every pair or inapplicable in every pair; at least one
counter must decrease in every pair; and none may increase in any trial. A
counter that fell in one pair but stayed flat or rose in another is
`contradictory`, so a first cheap trial cannot carry a claim on its own. The
single-trial report keeps the same fields and applies the same rule to its one
pair. The pair's final `status` is authoritative: any `invalid`, `regression`
or `expected-change` pair makes `savings.eligible` and `savings.claimed` false
even when a counter fell. Otherwise `comparison.work.savings.claimed` is false
and `reason` names the blocker (`missing side`, `missing paired trial
evidence`, `a side failed`, `missing final evidence`, `observed outcome
changed`, `unknown work counts`, `inconsistent work evidence`, `work
increased`, or `no work difference`); for a pair verdict it names the deciding
problems, such as `pair is invalid: fixture-identity-mismatch` or
`pair regressed: correctness-regression`. Per-counter metrics, per-trial
evidence, `reduced`, `increased`, `varied` and `unknown` are still reported. A
fix that recovers work after an earlier stop is not a savings claim when the
outcomes differ.

`validateComparisonRecord` rejects contradictory saved records that claim
savings for an invalid, regression or expected-change pair, claim savings
without eligibility, claim savings while work increased or stayed unknown, or
claim savings for a counter that did not decrease in every paired trial.

### Timing

Elapsed time is per-case child lifetime, measured by the side run. Compilation,
runner startup, prerequisite checks and build time are excluded. The comparator
never makes a speed claim:

- One trial is always labelled `descriptive-only` in the summary and JSON.
- `--trials <n>` repeats the paired selection on the same host and alternates
  which side runs first (`baseline-first`, `candidate-first`, …). The report
  keeps per-trial side records and reports sample count, mean, median, range
  and standard deviation for each side, plus the mean and median deltas.
- Repeated timing is labelled `paired-samples-descriptive`. That is descriptive
  evidence, not a significance test, threshold, dashboard or production-speed
  estimate.
- Work counts are compared separately from timing and are the primary evidence
  for eliminated work. They use per-trial counters, so reordering complete
  pairs changes only evidence order and timing samples, never the work verdict.

### Demonstrate the comparison

Using disposable prebuilt worktrees at `e4d5185` (baseline) and `3332128`
(candidate), as in the Movers section:

```sh
node scripts/compare-recovery.mjs \
  --baseline "$baseline" --candidate "$candidate" verdict-legacy-cap \
  --baseline-expect stopped --candidate-expect admitted --json > movers-paired.jsonl
```

A local single-trial run produced:

```text
EXPECTED CHANGE verdict-legacy-cap: outcome stopped -> admitted (declared); work votes 2 -> 3, corrections 1 -> 2, provider 1 -> 2, retries 0 -> 1; unknown: replay_coder, replay_reviewer, replay_rounds, replay_votes, replay_provider; savings none (observed outcome changed)
  timing 5855 ms vs 6840 ms; single trial, descriptive only (build time excluded)
SUMMARY 0 parity, 1 expected change, 0 regression, 0 invalid, 1 compared
```

Both sides passed their own declared expectations and the fixture identities
matched. The gain is the candidate admitting the recovered review without
repeating coder or reviewer work; the extra provider call, verdict and
correction reservation are the recovery work, and no savings or speed claim is
made because the outcomes differ. The earlier report's failed candidate run
(`baseline must not offer a retry`) is a fixture failure and produces
`status: invalid`, never an improvement.

Unchanged-target parity on the extended selection:

```sh
node scripts/compare-recovery.mjs --baseline "$checkout" --candidate "$checkout" --extended --json > extended-parity.jsonl
```

```text
SUMMARY 12 parity, 0 expected change, 0 regression, 0 invalid, 12 compared
```

Every paired counter delta was zero. The `probe-build-failure` parity case
remains at `coding` with zero resolutions, and `oracle-missed-defect` reports
`correctness fail -> fail` on both sides. Timing lines are individually labelled
descriptive; they are not a performance result.

A deliberately failed side is rejected:

```sh
node scripts/compare-recovery.mjs --baseline "$checkout" --candidate "$checkout" response-auto \
  --baseline-expect finished --candidate-expect stopped --json > failed-side.jsonl
```

```text
REGRESSION response-auto [malformed-review]: outcome finished; work unchanged (coder 2, reviewer 6, attempts 2, rounds 3, votes 6, corrections 1, retries 0, provider 1); savings none (a side failed)
  timing 11915 ms vs 12113 ms; single trial, descriptive only (build time excluded)
  problem: candidate did not meet its expected result (outcome): fixture did not reach expected outcome: stopped (observed finished)
SUMMARY 0 parity, 0 expected change, 1 regression, 0 invalid, 1 compared
```

The command exits `1`. The candidate actually finished, so its expected
`stopped` result failed; the comparator keeps both side records and claims no
savings from the failed expectation.

The false-readiness control stays visible in the paired output. On
`oracle-missed-defect`, both sides reach readiness and the independent oracle
reports `fail`, so the pair is `parity` with findings on both sides:

```text
PARITY oracle-missed-defect [invalid-implementation]: outcome done; correctness fail -> fail; work unchanged (…); savings none (no work difference)
  finding: baseline applied readiness to a candidate its independent oracle judged incorrect
  finding: candidate applied readiness to a candidate its independent oracle judged incorrect
```

The fixture test passes because it detected false readiness; the comparator does
not turn that into a candidate improvement, and a candidate that lost a
previously passing oracle result is a `correctness-regression`.

## Report schema v2

`--json` writes exactly one JSON Lines record per attempted case to stdout,
including cases that fail before final evidence. Fixture diagnostics go to
stderr, so stdout remains parseable even when a case does not. Every record is
validated against the schema before it is printed.

### Sample record

Abridged `response-auto` record. `…` stands in for omitted values; the real
line contains every field described below.

```json
{
  "schema_version": 2,
  "case": "response-auto",
  "group": "malformed-review",
  "revision": "a25be9b…",
  "fixture": "response-auto",
  "fixture_sha256": "a2ba…",
  "fixture_files_sha256": {
    "omp/tesselate.test.ts": "0e70…",
    "omp/tests/fixtures/worker.cjs": "…",
    "omp/oracles/evaluate-readiness.cjs": "…"
  },
  "binary_sha256": "…",
  "workflow_modules_sha256": "…",
  "node_version": "v24.22.1",
  "runtime": { "node": "v24.22.1", "platform": "linux", "arch": "x64" },
  "passed": true,
  "elapsed_ms": 11299,
  "expected_outcome": "finished",
  "observed_outcome": "finished",
  "observation_status": "final",
  "required_observations": ["workflow reaches finished", "one bounded provider call", "…"],
  "counters": {
    "coder_launches": 2,
    "reviewer_launches": 6,
    "task_attempts": 2,
    "review_rounds": 3,
    "admitted_verdicts": 6,
    "correction_reservations": 1,
    "mock_provider_calls": 1
  },
  "receipt_replay_delta": {
    "coder_launches": 0,
    "coding_attempts": 0,
    "full_reviewer_launches": 0,
    "review_rounds": 0,
    "admitted_verdicts": 1,
    "correction_calls_reserved": 0,
    "mock_provider_calls": 0
  },
  "second_resume_delta": null,
  "evidence": {
    "workflow": { "workflow_state": "finished", "phase": null, "recovery_outcome": null },
    "admission": { "admitted_verdicts": 6, "conflicting_reviewer_verdicts": null, "correction_calls_reserved": 1, "correction_actions": null, "scripted_retry_authorizations": 0 },
    "review": { "review_rounds": 3, "full_reviewer_launches": 6, "coder_launches": 2, "coding_attempts": 2, "independent_reviewers": null, "final_passes": null, "final_reviews": null, "initial_reviews": null, "initial_rejections": null, "succeeded_reviewer_attempts": null, "duplicate_reviewer_votes": null, "verdicts_preserved": null, "rounds_preserved": null },
    "validation": { "validation_passed": null, "validation_outcome": null, "validation_sha": null },
    "readiness": { "ready_checkpoint": null },
    "correctness": { "oracle": null, "oracle_evaluation": null, "oracle_readiness": null, "oracle_status": null, "oracle_signal": null, "oracle_error": null, "oracle_workflow": null },
    "recovery": { "fault_fired": null, "…": "other recovery fields are null for this case" },
    "compile": { "…": "all compile fields are null for this case" }
  },
  "shas": { "delivered": null, "validation": null, "reviewed": null, "before": null, "after": null, "evaluated": null },
  "observations": [{ "point": "final", "workflow_state": "finished", "…": "fixture points in arrival order" }],
  "error": null,
  "failure": null
}
```

### Field semantics

| Field | Meaning |
| --- | --- |
| `schema_version` | `2`. See the migration note below. |
| `case`, `group` | Stable case ID and extended group, or `null` for the quick pair and the Movers comparison. |
| `revision` | Target checkout `HEAD` at report time; `null` if Git cannot resolve it. |
| `fixture` | Fixture label from the final observation, or the case ID when no final observation exists. |
| `fixture_sha256` | Combined digest of `omp/tesselate.test.ts`, every `omp/tests/fixtures/*.{cjs,ts}` helper and every `omp/oracles/*.cjs` input. Computed from the harness checkout, not `--target`. |
| `fixture_files_sha256` | Per-file fixture and oracle digests, so a changed helper is identifiable. |
| `binary_sha256` | Target `target/debug/tesselate` digest. |
| `workflow_modules_sha256` | Combined digest of the target `omp/tesselate.ts`, `workflow.ts` and `roles.ts`. |
| `node_version`, `runtime` | Node version plus platform and architecture. `node_version` remains for v1 readers. |
| `passed` | Fixture assertions passed, the observed outcome matched `expected_outcome`, and every required observation was met. This is test success, not feature correctness. |
| `elapsed_ms` | Child lifetime from spawn to exit and cleanup, measured monotonically. Compilation and runner startup are excluded; the runner never builds. |
| `expected_outcome`, `observed_outcome` | Workflow outcome only. Movers records may use `admitted` or `stopped`; `observed_outcome` is `null` without final evidence. |
| `observation_status` | `final`, `partial` (some points arrived) or `none`. Partial observations are preserved in `observations`. |
| `required_observations` | Evidence descriptions the registered case requires, in registry order. Validation re-runs the registry checks against the observations instead of trusting this list; records for unregistered cases must leave it empty. |
| `counters` | See the counter mapping below. `null` means unknown or inapplicable for that case, never zero. |
| `receipt_replay_delta` | Counter changes across receipt replay, keeping the pre-v2 raw field names. `null` when no replay baseline exists. |
| `second_resume_delta` | Counter changes across a crash case's second resume, using `counters` names. `null` when not applicable. |
| `evidence` | Categorized evidence; see the category table below. |
| `shas` | Delivered, validation, reviewed, before and after SHAs, plus `evaluated`. `evaluated` is the validation SHA when recorded, else the delivered SHA; null if neither exists. |
| `observations` | Every fixture point received in order, including `before_scoped_review`, `after_first_transport_failure`, `before_receipt_replay`, `before_second_resume` and `final`. |
| `error`, `failure` | `failure` is `{kind, detail}` or `null`; `error` equals the sanitized detail for v1 readers. |

Counter mapping (these are observed counts, not estimates):

| Report counter | Raw observation field |
| --- | --- |
| `coder_launches` | `coder_launches` |
| `reviewer_launches` | `full_reviewer_launches` |
| `task_attempts` | `coding_attempts` |
| `review_rounds` | `review_rounds` |
| `admitted_verdicts` | `admitted_verdicts` |
| `correction_reservations` | `correction_calls_reserved` |
| `mock_provider_calls` | `mock_provider_calls` |

`mock_provider_calls` counts received loopback requests. It is not a model-cost
measure and no cost field is inferred from it.

Evidence categories keep separate decisions separate:

| Category | What it records |
| --- | --- |
| `workflow` | Persisted workflow state, phase and recovery outcome. |
| `admission` | Admitted verdicts, conflicting-reviewer votes, correction reservations and scripted retry authorizations. |
| `review` | Review rounds, coder and reviewer launches, task attempts, independent reviewer count, passes, duplicate votes and replay preservation. |
| `validation` | Project validation pass/fail, outcome and exact SHA. |
| `readiness` | Whether the before-readiness checkpoint was applied. Not evidence of correctness. |
| `correctness` | Independent oracle result, readiness verdict, clean exit/crash status and evaluated workflow. |
| `recovery` | Injected fault trigger, second-resume inertness, truncation receipts, budget stop details and provider calls after restart. |
| `compile` | Pre-fix and post-fix regression probe exits, assertion/build classification, inconclusiveness, finding resolutions and rejected unsupported claims. |

A record can be green while reporting a correctness failure. In
`oracle-missed-defect`, the test passes because it detected false readiness:
`passed: true`, readiness applied, `validation.validation_passed: true`, and
`correctness.oracle_evaluation: "fail"` with `oracle_status: 1`. A crashed or
timed-out oracle is `inconclusive`, not detection, and fails the test before a
final observation.

### Failure kinds and hygiene

| `failure.kind` | Meaning |
| --- | --- |
| `timeout` | Case watchdog expired. |
| `interrupted` | Runner received `SIGINT` or `SIGTERM`. |
| `crash` | Fixture child terminated by a signal. |
| `exit` | Child exited nonzero without a fixture error message. |
| `fixture` | Fixture reported an error before exiting nonzero. |
| `harness` | Assertions, a final observation or another required harness condition was missing. |
| `outcome` | Fixture reached a different workflow outcome than expected. |
| `observation` | A required observation was unmet. |

Failure detail is sanitized before it reaches either stream: sandbox, checkout
and target paths become `<sandbox>`, `<checkout>` and `<target>`; fixture temp
roots become `<fixture-root>`; bearer credentials, common token shapes and
`*TOKEN`/`*KEY`/`*SECRET`/`*PASSWORD` assignments are redacted; control
characters are stripped; detail is capped at 500 characters. Observations hold
counts, SHAs, booleans and fixed fixture labels, not prompts, credentials or
raw repository content.

### Validating records and exit codes

```sh
node scripts/check-recovery.mjs --extended --json > recovery-extended.jsonl
node scripts/check-recovery.mjs --validate-report recovery-extended.jsonl
```

`--validate-report` checks every nonblank line against schema v2 and prints a
summary without re-running cases. It exits nonzero for a malformed or
incomplete record and names the source line, case and inconsistent field
without repeating observation values. Validation recomputes counters,
categorized evidence, SHAs, the receipt-replay delta and the second-resume
delta from `observations` with the writer's rules, so an edited measurement or
a zero standing in for unavailable evidence is rejected. A passing record must
have exactly one final observation, an observed outcome matching
`expected_outcome`, and every evidence check registered for its case met by the
observations; null evidence is never treated as zero. A well-formed failed
record keeps its partial or empty observations. The schema is unchanged, so
existing schema-v2 records need no format migration; validation re-runs the
current case registry, so a record that predates a change to its case's required
observations must be regenerated. A complete extended JSON run produced fifteen
parseable records, one per constituent case, and
`VALID recovery-extended.jsonl: 15 passed, 0 failed, 15 attempted, 11 groups`.
`bun test omp/tests/recovery-report.test.ts` validates representative records
for normal readiness, expected refusal, exhausted budget, detected false
readiness, crash/replay with no duplicate spend and harness failure before final
evidence. `bun test omp/tests/compare-recovery.test.ts` drives the paired
aggregation and exit decision with extra, missing and duplicate rows, an extra
row only in a later trial, unexplained nonzero exits, a short trial set, a
passing expected stop, an exit 1 explained by its selected failing case, and an
unselected failing row that cannot explain exit 1. The report test also checks
path and token redaction, null-versus-zero counters and rejection of malformed
records. The deliberately failing Movers invocation
above wrote one failed record and exited `1`.

| Exit code | Meaning |
| ---: | --- |
| `0` | Every selected case passed, or `--help` succeeded, or the report validated. |
| `1` | A case failed, the run was interrupted, or report validation failed. |
| `2` | Invalid invocation or missing prerequisite: unknown case/group, bad option, missing binary/module, or unreadable report. |

A JSON run still writes one record for a failed case and returns `1`; an
invalid invocation writes no record and returns `2`.

### Migration from schema version 1

Version 2 adds `fixture`, `runtime`, `observation_status`, `counters`,
`second_resume_delta`, `evidence`, `shas`, `failure`, and crash-case
`before_second_resume` points. Existing field names and meanings are unchanged,
except `error` is now sanitized as described above. Readers should branch on
`schema_version`: treat v1 records as lacking the new fields and as carrying the
old unsanitized `error`. Saved v1 JSON Lines do not need rewriting; the runner
emits v2 only.

## Pull-request check

The `simulation-recovery` GitHub Actions check runs the focused simulation
helper, report and comparison tests, a locked Rust build and the default quick
pair. Pull requests that change the coordinator, workflow modules, harness,
reports, fixtures or oracles run the extended selection instead. Manual dispatch
runs the full check by default. The job validates schema-v2 JSON Lines, exact
case coverage, same-target paired parity and negative controls for invalid
reports and false savings. It fails on missing cases, invalid evidence,
unexpected outcomes, timeouts and command failures, and never gates on wall
time or mock provider cost.

On failure it retains only a sanitized summary with case names and rerun
commands; raw JSON Lines and sandbox state are not uploaded. The workflow uses
read-only permissions, no secrets, a non-persisted checkout and SHA-pinned
actions. See [the CI check guide](ci-recovery-check.md) for triggers,
prerequisites, local reproduction and branch-protection setup.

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

Each row keeps test pass/fail separate from the expected and observed workflow
outcomes, preserves observations collected before a failure, and records the
categorized evidence described in [Report schema v2](#report-schema-v2). A
failure still exits nonzero; without a final observation the workflow outcome
and every counter that depends on it are `null`, not zero.

No provider is started by `verdict-unrepairable`, so its provider count is
`null`, while the ledger confirms zero reservations. The refusal reports the
preserved peer verdicts and the number admitted for the conflicting reviewer
separately.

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
prebuilt checkout; it works with every selection described above and does not
build or switch branches. For one selected case, `--expect` declares which
outcome counts as a test pass without changing fixture assertions. The default
for this case is `admitted`.

From the simulation branch, using two disposable, prebuilt worktrees at the
revisions shown, compare both sides in one invocation:

```sh
node scripts/compare-recovery.mjs \
  --baseline "$baseline" --candidate "$candidate" verdict-legacy-cap \
  --baseline-expect stopped --candidate-expect admitted --json > movers-paired.jsonl
```

Individual sides remain available for diagnosis:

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

## Extended selection, not a replacement for the broader suite

Run the affected group during development, the quick pair before pushing, and
the relevant extended groups before merging coordinator, review, validation or
recovery changes. Do not replace broader project tests with this selection.
Add a case only when it protects a real change or reproduces a specific
incident; prefer a fast unit test for a local rule.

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

The extended cases reuse the existing `happy-path`, `response-auto`,
`response-bound`, `response-recovery`, `verdict-legacy-cap` and
`verdict-truncated` fixtures. Check what each actually proves before adding an
assertion; a process exit alone is not coverage.

## Shared worker, fault and evidence helpers

The mock reviewer uses `omp/tests/fixtures/review-mutations.cjs` for the
recurring omitted-array, missing-assessment and contradictory-verdict cases.
The helper copies the response, rejects mismatched inputs, and does not supply
expected coordinator outcomes.

The scripted worker lives in `omp/tests/fixtures/worker.cjs`; every smoke
fixture installs that one file as `omp`. Each launch record carries the
coordinator's session directory, so evidence checks use the durable worker
label instead of parsing user-facing prompt prose. The scripted Freehand
launcher lives in `omp/tests/fixtures/launcher.cjs` and is installed as
`freehand`; its result, detached and stock modes cover response correction,
detached start and driver-only bridge setup without per-scenario copies.

`omp/tests/fixtures/faults.cjs` maps a named scenario to exactly one injection
point and, when the workflow reaches the same point repeatedly, the occurrence
to crash on. It records the point, scenario, occurrence and PID when it fires.
`verifyFaultTrigger` rejects a missing trigger, a trigger from another scenario,
a trigger at an unexpected point and a trigger on the wrong occurrence.
`crash-disposition`, `crash-correction-dispatch`, `cross-round` and
`two-corrections` share the disposition injection point; the recorded scenario
and occurrence keep them distinct. `shared-regression-crash`,
`shared-regression-legacy` and `driver-repair` share the regression-evidence
point. `omp/tests/fixtures/controller.cjs` counts occurrences, injects that
fault and exits with the fixture crash status only after the trigger is
recorded.

`omp/tests/fixtures/evidence.cjs` reads worker launches, tasks, review rounds,
verdicts and the supervision ledger. Its checks return explicit problems for
duplicate votes, missing or duplicate reviewer launches, missing successful
ledger attempts, non-independent reviewers, the wrong number of rounds and
replayed work. Replay comparison keys attempts, corrections, actions, deliveries,
instructions and grants by identity, so a replacement is detected even when the
count does not change; attempts, correction reservations and receipts,
authorizations, applied actions and acknowledgments must survive a second
resume unchanged, while incidental read timestamps do not participate. Crash
reports include the scenario and point that actually fired, not just a boolean.

Run `bun test omp/tests` for the helper and mutation checks; the relevant
recovery scenarios still exercise coordinator behavior.

### Adding a named incident

1. Put the scripted worker behavior in `worker.cjs`, or the response change in
   an input-checked mutation. Pass behavior inputs, never the expected
   coordinator outcome.
2. Register the case in `omp/run-tests.ts` and, when it belongs to the extended
   selection, add it to its group in `scripts/recovery-cases.mjs` with the
   observations that prove the outcome. Report validation reuses those checks,
   so the descriptions are never trusted from a saved report.
3. For a crash, add the scenario to `faults.cjs`. Reuse an injection point when
   the platform hook is the same; the recorded scenario must still be unique.
   Set `occurrence` only when earlier visits to the same point are expected. Run
   the case through `controller.cjs` and verify the trigger instead of checking
   a nonzero exit alone.
4. Use the `evidence.cjs` readers and checks instead of ad hoc JSON parsing.
   Required evidence is the trigger scenario and point, both launch and ledger
   identity, one dispatch and one persisted vote per reviewer per round,
   independent reviewers, the exact number of rounds, and unchanged launches,
   verdicts, rounds, task attempts, correction reservations and receipts,
   applied actions and acknowledgments after a second resume or receipt replay.
5. Add a negative control for any new check. `bun omp/tests/simulation-helpers.test.ts`
   must keep missing triggers, cross-scenario triggers, wrong occurrences,
   duplicate votes, missing or reused launches and replayed evidence failing.

Forbidden: writing passing verdicts on the coordinator's behalf, putting
expected coordinator outcomes in worker inputs, treating a missing trigger, a
wrong occurrence or an unrelated nonzero exit as a simulated crash, parsing
launch prose when a durable identifier exists, adding a generic scenario DSL,
changing the production CLI, adding a mock platform, calling live models, or
using installed bridges and real project state.

### Movers checkpoint overflow baseline

The `movers-checkpoint-overflow` case reproduces the incident at `53a9345`
without a live ledger, private transcript or Bitwars checkout. It runs the real
workflow and coordinator against a temporary Git repository and scripted
workers, and builds a synthetic Foundation-to-Movers history: one Foundation
correction, 18 independently assessed findings, a retained large advisory, three
distinct reviewer identities, and one Movers round whose 16 overlapping finding
entries all name the same reviewed SHA.

The case belongs to the extended `checkpoint-overflow` group, so CI enforces the
admission permanently; the default quick pair is unchanged. Its default
expectation is `admitted`, and the same probe can reproduce the pre-fix overflow
against a prebuilt `b2b6f44` checkout:

```sh
git worktree add /tmp/tesselate-baseline b2b6f44
cargo build --locked --offline --manifest-path /tmp/tesselate-baseline/Cargo.toml
node scripts/check-recovery.mjs movers-checkpoint-overflow --expect overflow \
  --target /tmp/tesselate-baseline
```

The permanent regression expectation is:

```sh
node scripts/check-recovery.mjs movers-checkpoint-overflow
```

A prebuilt checkout can be measured without rebuilding the invoking checkout:

```sh
node scripts/check-recovery.mjs movers-checkpoint-overflow --expect overflow --target "$baseline"
```

One sanitized local baseline on `b2b6f44` produced:

```text
PASS movers-checkpoint-overflow 26122 ms (overflow): native_open, 48750 native bytes, 16 findings, 18 resolutions
```

The fixture records the exact packet crossing the native `open` boundary with a
local capture shim around the real CLI. On that baseline the three reviewer
receipts were already admitted to the same round and SHA, and the Foundation
correction had 18 recorded resolutions. The next checkpoint failed in the native
`open` command, not in the TypeScript supervisor envelope, review admission or
retrieval:

```text
tesselate: invalid request: checkpoint packet exceeds 32 KiB; no evidence was truncated
```

No padding, artificial limit change or catch-all exit assertion is used. Serialized
UTF-8 bytes in the failing packet were:

| Section | Bytes |
| --- | ---: |
| native tuple (`[spec revision, packet]`) | 48,750 |
| packet alone | 47,946 |
| specification (included in both) | 801 |
| `reviews` | 36,515 |
| `resolutions` | 7,615 |
| `evidence_refs` | 971 |
| `prior_decisions` | 759 |
| `artifact_manifest` | 645 |
| `prerequisite_summaries` | 125 |
| `limits` | 98 |
| `assignment` | 63 |
| `validation` | 47 |
| `candidate` | 42 |
| `reason` | 18 |
| `unresolved_groups` | 2 |
| `operational_recovery` | 2 |
| `round` | 1 |

After the fix the same history remains fully assessable and fits every layer:

| Section | Bytes |
| --- | ---: |
| native tuple (`[spec revision, packet]`) | 15,085 |
| packet alone | 14,281 |
| specification (included in both) | 801 |
| `reviews` | 9,356 |
| `resolutions` | 1,087 |
| `evidence_refs` | 971 |
| `prior_decisions` | 759 |
| `artifact_manifest` | 645 |
| `prerequisite_summaries` | 125 |
| `limits` | 98 |
| `assignment` | 63 |
| `validation` | 47 |
| `candidate` | 42 |
| `reason` | 18 |
| `unresolved_groups` | 2 |
| `operational_recovery` | 2 |
| `round` | 1 |

The packet keeps all 16 finding IDs, severity and location under the reviewer
that raised them, all 18 prior disposition finding IDs and the reviewed SHA. The
36,515-byte review bodies are three immutable, hash-verified artifacts. One
bounded 8,192-byte retrieval returns the decisive finding evidence, proposed
corrections and resolution reasons; the manifest hash still matches the admitted
body. The grouped disposition ledger replaces 18 repeated resolution records with
one action entry, and the three reviewer identities remain distinct.

The same history's smaller first `reviews-complete` checkpoint serialized to
10,161 native bytes and was applied, so a missing verdict, worker crash or
unrelated setup failure cannot count as the reproduction. The fixture also
returns the measured `headroom_bytes`, `packet_sections` and `control_packet_bytes`
so a future build that no longer overflows reports how much room it has instead
of manufacturing a failure.

The boundary is layered. On a disposable build that raised only the native
`open` ceiling to 64 KiB, the same packet reached the TypeScript supervisor
envelope and failed there. Raising that too moved the failure to the
`supervisorRetrievalPrompt` 32 KiB ceiling. The production builder therefore
measures the native `(specification, packet)` tuple, the supervisor envelope and
the exact prompt, reserving room for one maximum retrieval and one rephrase turn.
A packet that fits one layer but not the others is still an overflow.

When the full packet crosses a ceiling, the same evidence is re-expressed in
ordered tiers: compact review claims with immutable artifacts, then a grouped
disposition ledger, then review-level disposition counts that point at that
ledger. No tier drops a verdict, finding identity, severity, location, reviewer,
candidate or unresolved group. A genuinely unrepresentable input throws before
anything is opened, naming the stage, run/task/round/SHA, measured prompt, packet,
native and specification bytes, the 32 KiB limit, the retrieval reserve and a
safe remedy.

The fixture resumes the disposable stopped state without a new coder, reviewer,
vote, review round, correction action or correction allowance. The supervisor
decision is applied to the same run, task, reviewed SHA and specification
revision, and the next dispatch pins a durable brief digest before any coder
launch. A second resume adds no correction action, checkpoint, allowance or coder
launch. The permanent checks compare the launch log and supervision ledger before
and after both resumes.

### Two-timeout handoff

The `timeout-handoff` case reproduces the P1 incident without a live checkout or
transcript. It runs the real workflow and coordinator against a temporary Git
repository and scripted workers, then:

1. Lets the first coder write an uncommitted file and exceed its one-second
   attempt budget. The controller checkpoints it to a private
   `refs/tesselate/salvage/...` ref before any replacement.
2. Lets the second coder run `git reset --hard` and `git clean -fd`, write a
   different uncommitted file, and time out. Its checkout is also checkpointed,
   and the first attempt's file is retained as evidence.
3. Authorizes a third coder with an explicit task repair grant. It reads the
   salvage inventory from its prompt, restores the first attempt's file from the
   ref, removes the discarded replacement file and commits only the recovered
   work.
4. Times out both reviewers. Reviewer 1 emits one bounded
   `TESSELATE_PARTIAL` marker; reviewer 2 emits none. Neither timed-out attempt
   becomes a vote. The later successful retries are the only two submitted
   verdicts.
5. Reloads the record, resumes twice more and verifies the launch log, votes,
   salvage refs and delivered SHA are unchanged.

The case belongs to the extended `timeout-handoff` group, so CI enforces it
permanently; the default quick pair is unchanged. A failed capture, mismatched
HEAD, conflicting restore and repeated capture are checked by
`omp/tests/timeout-handoff.test.ts` before the full incident runs.

The [schema-v2 report](#report-schema-v2)'s `fixture_sha256` covers the test
module, every `omp/tests/fixtures/*.{cjs,ts}` helper and every
`omp/oracles/*.cjs` input; `fixture_files_sha256` lists each file separately.
Workflow modules remain identified by `workflow_modules_sha256`, so fixture and
target changes stay distinguishable. Validate a saved run with
`node scripts/check-recovery.mjs --validate-report <report.jsonl>`.

## Expand only when the simpler approach falls short

| Trigger | Next investment |
| --- | --- |
| A real behavior bug cannot be expressed with `feature.txt` | Add one dependency-free function with an inclusive shipping weight limit, known broken revision and independent boundary cases outside the worker checkout. Check the delivered SHA. Grow a calculator only if later cases need it. |
| Multiple tests duplicate worker mistakes | Extract a small typed behavior or response mutation helper. Start with one omitted field or contradictory verdict. Keep expected answers out of worker inputs. No YAML parser until scenario authors need one. |
| An incident is hard to recreate | Keep a sanitized response shape, trigger, expected receipts and forbidden actions as a named fixture. Regenerate identities and credentials. Never import a live ledger or private transcript. |
| Fixed cases miss interactions | Add seeded combinations. Save actual fault triggers, logical actors and event order for replay; a seed alone cannot reproduce concurrency. Report divergent or unused triggers. |
| Real waits dominate a deadline or lease test | Introduce a controllable clock only on that path. Keep a real watchdog. Separate simulated production latency from measured coordinator time. Never change the host clock. |
| Manual comparisons become repetitive | `compare-recovery.mjs` already runs paired selections and repeated trials. Add trends or distributions only when a recurring question needs them. Record both successes and stops, sample sizes and unknowns. Avoid a dashboard until it answers a recurring question. |
| Prompt changes pass mocks but fail live | Run a separate opt-in real-model evaluation on the tiny fixture. Use observed usage and latency to calibrate estimates; never make network calls part of the offline default. |

Related: [response correction](response-correction-spec.md) and
[recovery and traceability](recovery-and-traceability-spec.md).
