# Simulation recovery CI check

The pull-request check is named **`simulation-recovery`**. It runs the recovery
simulation from [the simulation spec](simulation-and-benchmarking-spec.md) and
fails on a missing case, invalid JSON Lines record, unexpected outcome, timeout,
command failure or unexplained paired-run result. It never gates on wall-clock
speed or mock provider cost.

## Triggers

- `pull_request` on `opened`, `synchronize`, `reopened` and `ready_for_review`.
- `workflow_dispatch` with a `selection` input. The default is `extended`; choose
  `quick` only to reproduce the local two-case default.

The workflow lives in [`.github/workflows/recovery-check.yml`](../.github/workflows/recovery-check.yml).
The job name, not the workflow filename, is the status-check name maintainers
should require. Do not rename the job without updating the branch-protection
rule.

## Selection

Pull requests run the local two-case default unless a changed path affects the
coordinator, workflow modules, harness, reports, fixtures or oracles. The
path-based selection widens to the full extended selection for:

- `src/**`, `tests/**`
- `Cargo.toml`, `Cargo.lock`, `build.rs`, `rust-toolchain*`, `.cargo/**`
- `omp/**`
- `scripts/**`
- `.github/workflows/recovery-check.yml`

Documentation, README and other repository files keep the quick pair. The
selection is computed from `git diff base...head`, not from a successful
process exit. An unresolvable base or head fails the job instead of falling
back to quick.

The full extended selection has fifteen cases in eleven groups. It includes the
`checkpoint-overflow` regression for the Movers incident, the `timeout-handoff`
two-timeout coder/reviewer recovery and the `bitwars-scale` continuous run. The
continuous run is one durable run ID across the oversized intake rejection, five
Foundation rounds and 23 findings, timeout/stall/deadline recovery, the scoped
recheck, the Movers 16-entry incident with a durable-admission restart, a real
revision and readiness. It has its own 150-second watchdog. Intentional stops
remain expected results: `verdict-unrepairable` and `response-bound` stop,
`verdict-truncated` idles, `probe-build-failure` stays in `coding` and
`oracle-validation-blocks` stays in `integrating`. `oracle-missed-defect` stays
green while its independent oracle reports `fail`; that is the known
false-readiness control, not a candidate improvement.

## What the job runs

1. The focused simulation helper, report and comparison tests with Bun:
   `omp/tests/simulation-helpers.test.ts`, `recovery-report.test.ts`,
   `compare-recovery.test.ts`, `recovery-compare.test.ts`,
   `target-preflight.test.ts`, `timeout-handoff.test.ts` and
   `ci-recovery.test.ts`.
2. `cargo build --locked` for the coordinator. Dependency fetch is allowed
   during the build; simulations do not call live models or reach the network
   beyond loopback.
3. `node scripts/check-recovery.mjs [--extended] --json > cases.jsonl`, followed
   by `--validate-report cases.jsonl`. The continuous run is selected by
   `--extended bitwars-scale` for a faster local reproduction.
4. `node scripts/compare-recovery.mjs --baseline . --candidate . [--extended]
   --json > pairs.jsonl` for the same-target paired path.
5. `node scripts/ci-recovery.mjs validate` for exact expected-case coverage,
   schema-v2 validation, same-target parity identities, no claimed savings and
   no fatal pair problems.
6. `node scripts/ci-recovery.mjs negative-controls` on the saved reports. It
   proves an edited record is rejected, a parity pair claiming false savings is
   rejected, and a missing case is detected.

The gate uses Node with type stripping (tested with 24.10.0), Bun (tested with
1.5.0), Git and a Rust toolchain on `ubuntu-24.04`. The job is bounded to 40
minutes; the simulation step is bounded to 30 minutes and each fixture keeps its
90-second watchdog.

## Permissions and retained evidence

- Workflow permission is `contents: read` only. No repository secrets are used.
- Checkout credentials are not persisted (`persist-credentials: false`).
- Third-party actions are pinned to commit SHAs.
- On failure, the job writes `failure-summary.md` with the selection, stage,
  sanitized gate problems, failed case names, sanitized pair diagnoses and rerun
  commands. Only that file is uploaded, with a seven-day retention.
- Raw JSON Lines, observations and sandbox state are not uploaded. Raw reports
  remain in the runner temporary directory and are discarded with the runner.
- Failures are sanitized with the existing report redactions (`<checkout>`,
  `<target>`, `<sandbox>`, `<fixture-root>`, token shapes and capped detail).

## Local reproduction

Use the same checkout and tool versions as the job:

```sh
cargo build --locked
node scripts/ci-recovery.mjs run --selection quick --artifacts .ci-recovery
```

For the full check:

```sh
node scripts/ci-recovery.mjs run --selection extended --artifacts .ci-recovery
```

The run writes `cases.jsonl` and `pairs.jsonl` under `.ci-recovery/` and prints a
pass line only after coverage, parity and the negative controls pass. It writes
`failure-summary.md` there on failure. The local two-case default is unchanged:

```sh
node scripts/check-recovery.mjs
```

Reproduce the individual gates from saved reports:

```sh
node scripts/check-recovery.mjs --extended --json > cases.jsonl
node scripts/check-recovery.mjs --validate-report cases.jsonl
node scripts/compare-recovery.mjs --baseline . --candidate . --extended --json > pairs.jsonl
node scripts/ci-recovery.mjs validate --selection extended \
  --case-report cases.jsonl --pair-report pairs.jsonl
node scripts/ci-recovery.mjs negative-controls --selection extended \
  --case-report cases.jsonl --pair-report pairs.jsonl
```

To exercise the path-based selection without pushing:

```sh
node scripts/ci-recovery.mjs select --mode auto --base origin/main --head HEAD \
  --github-output /tmp/recovery-selection
cat /tmp/recovery-selection
```

The command exits `2` for an invalid invocation or missing prerequisite and `1`
for a failed case, report, pair or control.

## Requiring the check

Changing branch protection is outside this issue. A maintainer can require the
check once it has run at least once on a pull request:

1. Open **Settings → Branches** for the protected branch.
2. Add or edit the branch protection rule.
3. Enable **Require status checks to pass before merging**.
4. Search for and select **`simulation-recovery`**.
5. Save the rule. Optionally require the branch to be up to date before merging.

The check is stable across pushes. A new commit starts a new run and cancels the
previous run for the same pull request.

## Verification evidence

Initial rollout evidence from pull request #36:

- [Passing extended pull-request run](https://github.com/AndrewSamaha/tesselate/actions/runs/50677939960)
  on commit `4957cc1`: twelve case records, twelve same-target parity records,
  expected coverage, schema-v2 validation and the negative controls all passed.
- [Confirmation extended dispatch](https://github.com/AndrewSamaha/tesselate/actions/runs/50678478178)
  on the same commit: the same full check passed again.
- [Controlled failure run](https://github.com/AndrewSamaha/tesselate/actions/runs/50679952222):
  a temporary branch changed `verdict-unrepairable` to expect `done` instead of
  `stopped`. The quick check failed at the case report with
  `fixture did not reach expected outcome: done (observed stopped)`, did not run
  the paired path, and wrote only the sanitized failure summary. The temporary
  branch was deleted after the run.

The controlled failure failed the simulation gate itself, not a setup step or
an unrelated test. The initial rollout also exposed a stale resume error that
made `verdict-truncated` report a stopped run after an intentional pause; the
fix is included in this change and is exercised by the extended selection.
