# Tesselate

Tesselate is a local coordination service for coding agents. It gives a supervisor, coding agents, and independent reviewers a shared workflow across local Git repositories. Agent harnesses run the agents; Tesselate coordinates their assignments, worktrees, messages, reviews, and decisions.

The MVP is local and Unix-only. It uses a single SQLite database and does not host models, connect to remote repositories, or merge changes into a project's primary branch.

## What it does

- Coordinates runs, dependent tasks, assignments, leases, and bounded retries.
- Reopens a budget-exhausted task after an explicit supervisor repair choice.
- Creates isolated Git worktrees and records submitted commit references.
- Enforces independent review rounds, findings, and finding dispositions.
- Supports optional human approval gates resolved through the CLI.
- Serves concurrent agent sessions through MCP over a local Unix socket.
- Persists workflow history in SQLite and exports portable JSON Lines and Markdown artifacts.

## How it fits together

Tesselate is the coordination layer; an agent harness runs the agents. In the
[OMP integration](#omp-integration), the extension inside the parent OMP session
acts as the supervisor: it gathers the feature specification and launches
separate `omp -p` processes. The standard workflow uses one coder and two
reviewers with separate worktrees and role-specific credentials.

```mermaid
flowchart TD
  P["Parent OMP session<br/>(supervisor, spec intake)"] -->|spawns| C["omp -p coder"]
  P -->|spawns| R1["omp -p reviewer 1"]
  P -->|spawns| R2["omp -p reviewer 2"]
  P -->|"CLI calls"| T["Tesselate state<br/>run, tasks, leases, reviews"]
  C --> W["Tesselate coder worktree"]
  R1 --> D1["Externally created<br/>detached review checkout"]
  R2 --> D2["Externally created<br/>detached review checkout"]
```

A **Tesselate run** is the logical wrapper: `run_id` groups the supervisor,
coder, reviewers, worktrees, reviews, and artifacts. Tesselate’s internal
“sessions” are credential sessions, not agent processes. It does not host the
model or the agent loop.

In the OMP flow, the extension calls the `tesselate` CLI directly against
SQLite. The separate `tesselate serve` coordinator and MCP socket are for MCP
clients; they are not required for the `/feature` workflow.

## Requirements

- Rust toolchain and Cargo
- Git
- Unix-like operating system (the coordinator and MCP adapter use Unix-domain sockets)

## Build and test

```sh
cargo build
cargo test
```

The end-to-end acceptance scenario creates temporary local Git repositories and launches the real coordinator and MCP adapter processes:

```sh
cargo test --test f11_e2e -- --nocapture
```

For a quick coordinator regression check, build the debug binary and run:

```sh
node scripts/check-recovery.mjs
# Any case against a prebuilt checkout:
node scripts/check-recovery.mjs crash-review --target /path/to/prebuilt/checkout
# Compare two prebuilt checkouts on identical fixtures:
node scripts/compare-recovery.mjs --baseline /path/to/baseline --candidate /path/to/candidate
```

This uses mock workers, disposable state and real Git. It checks both successful
response recovery and a refusal that must stay blocked. Use a recent Node with
type stripping and see the [simulation spec](docs/simulation-and-benchmarking-spec.md)
for single-case commands and coverage limits. No model or installed bridge is needed.

The `simulation-recovery` GitHub Actions pull-request check runs those fixtures,
validates the JSON Lines reports and expected case coverage, and exercises
same-target paired parity with negative controls. Reproduce the full gate
locally with:

```sh
node scripts/ci-recovery.mjs run --selection quick --artifacts .ci-recovery
```

See [the CI check guide](docs/ci-recovery-check.md) for triggers, the extended
selection, retained evidence and branch-protection setup.

## Operating and recovering a run

The [operator recovery guide](docs/operator-recovery.md) documents the start
request contract and byte limits, the committed-specification-by-SHA pattern
alongside the Bitwars synced-`main` guard, unfinished-run attestation, credential
versus Driver-attachment versus authority failures, and the stopped-state matrix
with its supported operations and explicit absence of automatic recovery.

## Quick start

Bootstrap the first supervisor credential. Tesselate writes it to a private credential file and returns the credential once in the JSON response. Keep that response private.

```sh
cargo run --bin tesselate -- credential bootstrap --actor-name supervisor
```

Create a project configuration file. Repository paths and `artifact_dir` may be relative to the configuration file's directory.

```toml
name = "example"
artifact_dir = ".tesselate-artifacts"

[[repositories]]
id = "app"
path = "/path/to/app"

[workflow]
max_duration_hours = 24
max_concurrent_assignments = 4
max_task_retries = 2
max_review_rounds = 3

[review]
min_independent_reviewers = 2

# Optional. Omit [human] for autonomous operation.
[human]
completion_approval = false
high_severity_deferral_approval = false
```

Register the project with the `credential_file` path returned by bootstrap:

```sh
cargo run --bin tesselate -- \
  --credential-file /path/from/bootstrap/supervisor.token \
  project register --config ./project.toml --idempotency-key register-example
```

Start the shared coordinator in one terminal:

```sh
cargo run --bin tesselate -- serve
```

The default state directory is `.tesselate`; set `--state-dir` or `TESSELATE_STATE_DIR` to use another location. CLI commands and the coordinator use the same SQLite database in that directory.

Issue credentials for agent sessions using the supervisor credential. Each issued credential is stored under the state directory and shown only on first issuance:

```sh
cargo run --bin tesselate -- \
  --credential-file /path/from/bootstrap/supervisor.token \
  credential issue --actor-name coder-1 --role coder --idempotency-key issue-coder-1
```

Configure an MCP harness to launch `tesselate-mcp` with the issued credential and the coordinator socket. For example, the process needs these environment variables:

```text
TESSELATE_SOCKET=/path/to/.tesselate/coordinator.sock
TESSELATE_CREDENTIAL=<credential for this agent>
```

The adapter speaks MCP on stdio and forwards requests to the shared coordinator. Never put credentials in tool arguments or logs. Use `tesselate call` for any versioned coordination tool, or the purpose-built `inspect`, `human`, `workspace`, and `artifact` commands. Mutating calls require an idempotency key.

## OMP integration

For OMP sessions working in repositories under `~/Development`, install the
bundled OMP extension and feature skill once:

```sh
tesselate install omp
```

This uses `~/Development/.tesselate` for private coordinator state,
credentials, run handoffs, worktrees, and artifacts. The installer places an
extension, skill, and credential-file-path configuration in the active user's
OMP agent directory; it adds no credentials or OMP files to a project repository.
When running a binary from this checkout instead of an installed `tesselate` on `PATH`, use
`./target/debug/tesselate install omp`. `install omp`, `uninstall omp`,
`project ensure`, and `project provision` default to this shared state directory;
other CLI commands retain the existing `.tesselate` default. Pass `--state-dir`
explicitly when calling those commands by hand against the shared installation.

Installation follows the active `OMP_PROFILE` / `PI_PROFILE`, if set; otherwise
it targets the default `~/.omp/agent` profile. Install separately for each named
profile. The generated OMP configuration stores credential **file paths**, not
bearer values. The installed CLI recovers an expired, non-revoked supervisor
session only from its owner-only local credential file; socket/MCP authentication
continues to reject expired credentials.

Start OMP in the repository, or from `~/Development` to select one. Discuss the
feature with the driving agent, then say, “Have Tesselate implement the version
we just agreed on.” Ordinary messages are not intercepted. The agent sends the
agreed goal, acceptance criteria, and constraints directly to Tesselate. Before
launching workers, Tesselate shows the selected repository and base, spec, UX
scope, workflow, and exact validation command for approval.

Use `/feature <goal>` if you want to explicitly open the guided intake instead.
To register a repository directly:

```sh
tesselate project ensure --repo ~/Development/bitwars
```

### Plan before coding

At setup, choose **UX design** for changes to user or player flows, decisions,
or feedback; **UX checklist** for small changes within an existing interaction;
or **No UX stage** for changes with no user-facing effect.

After approval, two independent planners inspect separate detached checkouts
of the same base and propose implementation steps, verification, and risks.
In UX design mode, a third, independent designer runs alongside them and
proposes the interaction, edge states, and observable checks. Planning and
design workers use read-only OMP tools and receive no provisioned files.

The supervisor selects one architecture proposal and, for UX work, reconciles
it with the design or writes a short checklist. It can ask one planner or
designer for one targeted revision. If a conflict remains, no coder starts:
clarify the requirements and choose **Start new run**.

The supervisor saves the selected plan, rationale, and any agreed UX brief in
`omp-runs/<run-id>/record.json` before coding. Coders and reviewers see the same
brief, not the alternatives. `/feature resume` reuses valid planning results and
the saved brief. Existing runs retain their original planning scope.

For an interrupted run, use `/feature resume` in OMP. It selects an existing
run for the chosen repository without asking for a new goal, acceptance criteria,
or validation command; `/feature resume <run-UUID>` targets one run directly.
The existing provisioning approval and validation-log retry safeguards still
apply. Restart OMP after `install omp` to load an updated extension.

When a task exhausts its coding retry or review round budget, OMP pauses and
offers a repair choice: try one more round, reset the attempt count to zero and
try again, or leave it for manual repair. The first two call
`tesselate.v1.tasks.repair`, which raises the run's pinned limits just enough,
reopens the task, and records a `task.repaired` event. Manual repair leaves the
run stopped or the comparison candidate failed; use `/feature resume` after
resolving the cause outside Tesselate.

When a resumed run completes, the extension writes
`omp-runs/<run-id>/completion.json` and injects a short completion message into
the OMP session so the agent and user see the result instead of only a transient
notification. Use `/feature status` for the latest run in the current repository,
or `/feature status <full-run-UUID>` for a specific run. Status works for active,
paused, stopped, and completed runs.

### Read the OMP run timeline

The coordinator records these bridge events alongside task and review events:

- `worker.attempt_started` records the launch attempt, worker label, role, and
  requested model. `worker.attempt_finished` records the outcome and any known
  exit code or recognized failure code. Join them by `payload.attempt_id`;
  retries of the same worker get a new attempt ID.
- `run.resumed` records the phase, round, and previous and effective worker
  models when OMP continues an unfinished run. Reading a completed run is not a
  resume.
- `notification.delivered` records a completion observed in the driving OMP
  session as a `tool_result` or `agent_message`, with its OMP session ID. It
  does not assert that the assistant replied or the user read it.

Read the events in `sequence` order:

```sh
tesselate --state-dir "$STATE_DIR" --credential-file "$CREDENTIAL_FILE" \
  call tesselate.v1.timeline.read \
  --params "{\"scope\":{\"run_id\":\"$RUN_ID\"},\"page\":{\"limit\":100,\"after\":null}}"
```

Use `next_cursor` as `page.after` to continue until a page is empty. Older events
are not backfilled. An interrupted attempt may lack a finish until OMP observes
its outcome on resume.

### Attempt-clock reminders

Supervised workers get more than the dispatch-time budget. OMP workers are stock
`omp -p` processes with discovery off (`--no-extensions`); Tesselate explicitly
loads the installed `deadline-reminder.mjs` extension, which adds no tools and
returns passive `additionalContext` after a tool result. Read-only
reviewer/planner roles keep `read`/`grep`/`glob`, and the tool result itself is
never rewritten. Freehand 0.1.4 gets an attempt-local `bash` wrapper first on
`PATH`; it runs the real `bash -lc` unchanged and appends one clearly labeled
note to the model-visible tool output after normal completion. Nested shells
never reach the wrapper, and the note never enters a pipeline, redirected file,
command substitution or the final JSONL result.

Reminders use the immutable attempt snapshot from the dispatch budget: above 50%
remaining every five minutes, 25-50% every two minutes, 10-25% every minute and
the final 10% at every eligible boundary, with a final-report warning at 5%.
Threshold crossings are delivered immediately, including in short attempts;
missed bands coalesce to the most urgent note. Notes are role-specific and
advisory: they never extend the cutoff, reset a budget, retry or cancel work,
pass an unrun check, accept late output, or serve as Driver steering.

If the attempt snapshot, installed assets, or the JS runtime for the Freehand
wrapper are missing, delivery is disabled and the prompt plus read-only snapshot
remain the visible fallback. No delivery receipt is fabricated. The focused
check is `node scripts/check-deadline-reminders.mjs`; the Freehand model-visible
case needs an installed Freehand 0.1.4 and is skipped otherwise.

### Compare two implementations

In OMP, use `/feature --workflow compare <goal>`, or explicitly ask for two
independent implementations in a feature request. OMP proposes a preset; the
start confirmation shows the agent counts and validation command. `standard`
remains the default unless the repository opts in.

Both coders start at the same base commit in separate worktrees and implement
the selected plan independently. Each candidate gets its own reviews and
revisions. The same approved command validates each reviewed candidate in a
dedicated detached checkout, then validates the winner again on the integration
branch. Candidate validation checkouts do not receive provisioned files. Use a
command that can run without those files for `compare`.

If both pass, a fresh read-only reviewer compares the two commits and recommends
`A`, `B`, or `neither`. You choose which candidate to integrate, if any. If
only one qualifies, Tesselate asks before integrating it and does not run a
head-to-head review. Neither passing means nothing is integrated. The winning
commit alone advances the integration branch; both lanes' histories stay in
the same run. `/feature resume` uses the saved preset and review progress, not
the current repo config.

To set a repository default or define named presets, add `.tesselate.toml` at
the repo root. A file is not required to use either built-in preset.

```toml
default_workflow = "standard"

[workflows.standard]
candidates = 1
reviewers_per_candidate = 2

[workflows.compare]
candidates = 2
reviewers_per_candidate = 2
comparison_reviewers = 1
winner_approval = "human"
```

The per-candidate reviewer count cannot be below the project's minimum.
Comparison requires two assignment slots, exactly one comparison reviewer,
and human approval.

### Driver-authored workflows

Ask the driving agent to use a custom roster, start from `standard@1` or
`compare@1`, or inspect and customize a saved template. The unversioned
`standard` and `compare` presets above retain their guided UX and comparison
flows. Use `/feature --workflow split-feature@2 <goal>` to select a particular
saved revision, or set `default_workflow = "split-feature@2"` in
`.tesselate.toml`. An unversioned custom name selects its latest revision.

For an ad hoc run, the driver sends `workflow_graph` (a JSON string) to
`tesselate_feature_start`. A format-1 graph names assignments by ID. Every
assignment has a `role` and `brief` and may specify a `model`.

| Assignment kind | Relationships and result |
| --- | --- |
| `advisory` | Read-only worker; optional `after` inputs; returns evidence. |
| `code` | Isolated implementation; optional `after` inputs and `base` commit-producing assignment. `combine` names two or more contributions whose exact tips the integrator must merge. |
| `review` | Independent reviewer of the code assignment named by `subject`. Include at least two and meet any higher project minimum. |
| `choose` | Selects one of `alternatives`, all advisory results or all reviewed commits. `owner` is `driver`, `worker`, or `human`; optional `after` inputs supply additional evidence. Commit alternatives must pass the approved validation command in isolated checkouts before selection. |

Set `output` to the code or choice assignment whose reviewed commit should
advance the integration branch. Omit it to get results back without integrating;
the driver can then append another batch or set the output. The run snapshots
the graph and selected revision, so `/feature resume` never reloads a template.
Custom role labels do not grant credentials or bypass approvals.

Advisory workers return a `summary` of at most 4,000 characters and may include
an `artifact` string with their full Markdown findings (up to 256 KiB in UTF-8).
Tesselate writes the Markdown to a private, run-local file outside Git
worktrees. Declared downstream dependencies receive the summary and an artifact
path, not the full body, so workers can search or read the file as needed. A
`choose` result retains the selected artifact; code reviewers receive the
subject's prerequisite evidence too. Inspect the paths in the run's `results`
with `tesselate feature status`. These local handoff files are not part of the
portable coordinator artifact export.

The driver uses `tesselate_feature_workflow` to `list`, `inspect`, `save`,
`revise`, or `continue`. `continue` takes the run ID and either an append-only
format-1 graph batch or the pending driver's `decision` and `reason`. `save`
publishes revision 1; `revise` takes the exact latest revision and publishes the
next one. Both take a graph or a run ID. Revisions are ordinary Git-trackable
files under `.tesselate/workflows/<name>/<revision>.json`; publish does not
commit them or change the repo default. Commit those files before starting
from the checkout, or use an ad hoc graph without writing any template files.

### Provisioning and validation

To opt into copying ignored local files for a repository, configure an
integration-only policy once. Bitwars' existing `.workmux.yaml` lists these paths:

```sh
tesselate project provision --repo ~/Development/bitwars \
  --copy .env --copy .env.local \
  --copy apps/web/.env --copy apps/web/.env.local \
  --copy apps/web/.env.development --copy apps/web/.env.development.local \
  --copy services/rts-engine/.env \
  --copy packages/content/.revisions
```

The private policy lives beside the generated project configuration under
`~/Development/.tesselate/projects/`; repeat the same command safely, or use
`--replace` to change its copy list. Other repositories can list their own
Git-ignored relative paths. Tesselate shows present and missing optional paths
for approval before creating a run, then snapshots files into the integration
worktree with owner-only permissions. It neither copies to coder/reviewer
worktrees nor executes workmux `post_create`, `pre_merge`, or `pre_remove` hooks,
which can run arbitrary commands. Symlinks, tracked paths, and changed
destinations stop provisioning for inspection; file contents are never logged.

Set a repository-wide validation default in `.tesselate.toml` at the repo root.
For example, to use a Bitwars engine build:

```toml
[validation]
command = "cargo build -p rts-engine"
```

OMP includes that command in the normal start confirmation without a separate
command prompt. To override it for one run, include the exact command in your
feature request (for example, “For this run, validate with `cargo test -p
rts-engine --lib`”). With no default, OMP proposes an existing build command
for the affected target when clear, and asks for a command only when it has
no proposal. `/feature resume` uses the approved command saved with the run.
A successful build verifies compilation, not feature behavior; choose a
targeted test when the acceptance criteria need it.

The extension launches separate OMP processes for coders and reviewers using
the initiating session's selected model. Select the model before starting or
resuming; an in-flight worker is not switched.
Ordinary OMP subagents share their parent's MCP connection and cannot represent
independent Tesselate roles. A task worktree is not the integration branch.
Coders and reviewers may install locked dependencies and run service-free
checks (typecheck, lint, unit or integration tests) in their own checkouts as
supporting evidence. Shared services — the app, engine, Redis, live games — are
forbidden in task worktrees, and the integration validation of the exact
reviewed SHA remains the authoritative result. Bitwars' configured ignored files
are copied into the integration checkout only after approval; absent optional
files are skipped. No automatic push, PR creation, or merge into local `main`.

## Running the workflow tests

The OMP harness reads `.tesselate.toml` with `Bun.TOML`, so its smoke suites
require [Bun](https://bun.sh) (`brew install bun`). Run all cases against the
local binary with:

```sh
bun omp/run-tests.ts            # every case
bun omp/run-tests.ts workflow   # one case
```

The same file also runs under `node omp/commands.test.ts` for the prompt-policy
check, which does not need Bun. Fixtures create their own Git worktrees and
never call a model.

## Freehand integration

Freehand is a driver and worker harness for **custom workflow graphs**. Start a
new Freehand session in a Git repository and ask it to design a Tesselate team
for the feature you agree on. It defines each role, brief, dependency, and
decision owner, then drives the graph. Presets are optional starting points.

Build Tesselate, then install into `~/.freehand/skills` (or `FREEHAND_HOME`):

```sh
cargo build --bin tesselate
./target/debug/tesselate install freehand
```

Requires Freehand 0.1.2 or compatible and Node.js 22.18+ on `PATH`.
Attempt-clock delivery is verified against stock Freehand 0.1.4; older
compatible releases keep the prompt and snapshot without live notes. The driver
command and Freehand workers use the same Tesselate state as OMP by default
(`~/Development/.tesselate`), but each run resumes in the harness it started
with. Workers are separate `freehand -p --json` sessions in isolated Git
checkouts using your Freehand model settings unless overridden in the graph.
Advisors and reviewers are told to use the shell only to inspect evidence;
this is role guidance, not an OS sandbox. No OMP process or MCP daemon is needed.

In a new Freehand conversation, say **“Use Tesselate to design a team for this
spec”** or use `/tesselate-workflow`. It will show you the exact base, graph,
and validation command before launching workers. Graphs can pause for new
assignments, driver-owned decisions, or human choices. Reviewed output is
integrated and validated on its own branch; nothing is pushed or merged into
`main`. See the [Freehand skill](freehand/SKILL.md) for the graph and checkpoint
contracts.

The shell interface is available separately. From the repository, use
`tesselate feature templates` or `tesselate feature status`; pass `--request -`
with JSON on stdin to target a run or make a graph change. For example:

```sh
tesselate feature status --request - <<'JSON'
{"repo":"/absolute/path/to/repository"}
JSON
```

For `start`, `resume`, and `continue`, an `awaiting_input` response contains
prompt IDs and the questions to show the person. Supply their answers in
`answers` as a map of prompt ID to exact response. Replay `start` if no run
exists yet; if a checkpoint returns a `run_id`, use `resume` for the answer.
`continue` is for an append-only graph batch or a driver-owned decision. It
saves either before executing the next stage, so after an interruption use
`resume` instead of reappending it. Run `tesselate uninstall freehand` to remove
unmodified installation files while keeping your state and runs.

To exercise the integration without contacting a model provider:

```sh
cargo build --bin tesselate
python3 freehand/smoke.py
```

## Reasoning Supervision (Opt-In)

Supervision uses stock harness prompt/result interfaces, without requiring
Freehand changes, custom startup events, or confined-reasoning protocols. The
Driver/Human Liaison designs the squad; examples and templates are optional,
while review policy and validation remain mandatory. Service-free fixtures do
not establish installed-harness compatibility or model judgment quality. See the
guide for the execution contract, trust limits, and verification evidence.

New explicit workflow graphs can enable checkpoint reasoning with
`"supervision": {"enabled": true}` in the Freehand start request. SQLite stores
immutable specifications, decisions, finding groups, instruction manifests, and
exact-commit validation evidence. The reasoning model proposes bounded actions;
the controller still enforces authorization, retries, review, and completion.

Opted-in Freehand start/continue/resume commands return detached launch receipts.
Independent reviewers share the run's global worker cap and can overlap when two
slots are available. Human escalations appear in status and use `feature resolve`
with the exact checkpoint/specification/evidence identity, followed by `resume`.
Live injection is unavailable: advisory controls are explicitly queued for the
next invocation, while urgent stop asks the owning runner to cancel its child.
Neither is falsely advertised as a delivered model instruction.

See [the usage and rollout guide](docs/reasoning-supervisor.md) for requests,
limits, verification, and intentionally unsupported rollout items. Legacy runs
are not silently adopted; existing choices and approvals keep their owners.

## Publishing, awaiting, and steering

`feature publish --request` pushes the validated head to a human-readable branch
without checking it out; `approve-publish` records the capability for that exact
branch and SHA. `feature await` blocks until a run reaches `needs-driver`,
`needs-approval`, `needs-retry`, `finished`, `stopped`, or `failed`.
`feature attention` is the replayable alternative: it takes a status snapshot
with a durable event cursor, then waits on the authoritative event history for
the next decision, approval, retry, stall, exhaustion, stop, or completion.
Reusing a cursor replays the same event identities; an unknown cursor is refused
and requires an explicit status resynchronization.
`feature reconcile` reports or clears a stale record left by a dead driver, and
`feature steer` queues an attempt-scoped control. In supervised stock runs,
NARROW_SCOPE/RETURN_VERDICT are carried as guidance to the next invocation;
STOP_AND_REPORT requests owned-runner cancellation and preserves partial work.
Legacy runs retain their queued-only `delivery-blocked` behavior. `feature prune`
removes a finished run's worktrees while keeping logs, artifacts, and the branch.

Supervised status reports liveness separately from progress. A verified owned
process, an unverified PID, a terminal receipt and no process are different
facts; a checkpoint commit, completed check or explicit partial review is
progress, while a growing log, heartbeat or tool-call count is not. A coder with
no meaningful progress for a configurable, bounded fraction of its attempt
allowance gets one warning per evidence epoch; a long active check is shown and
suppresses it. Use `tesselate_feature_workflow` `inspect-worker` for a read-only
view, or `steer`/`replace` with an attached Driver and a reason for bounded
guidance, cancellation of a verified owned process, or a later replacement with
a different model or brief. None of these resets spent attempts or weakens
review.

Review nodes accept `role_preset` (`api-seam-reviewer`,
`behavior-parity-reviewer`, `integration-reviewer`, `final-spec-auditor`), which
adds a scoped brief and a soft budget. Soft budgets guide verdicts with explicit
unverified items; opted-in runs also enforce separate hard execution deadlines.

Provisioning approvals are remembered per project as a hash of the copy list and
file contents. Start requests are their own approval; the only remaining
legacy interactive gates are a deliberate human `choose` node and an explicit
waiver of non-conventional commits. Opted-in reasoning can also escalate a
version-bound product or policy question.

## Live status

Watch the latest OMP-coordinated run, grouped by `run_id`, with one line per
agent:

```sh
tesselate status --watch
```

`--watch` shows one run by default. Pass a count to watch the most recently
updated runs, newest first:

```sh
tesselate status --watch 2
```

Completed, stopped, and paused runs are hidden while any run is active. When no
run is active, the most recent run is shown with a “No active runs” notice. Use
`tesselate status --all` or `tesselate status --watch --all` to include every run.

Each line shows the role, its assignment, elapsed time, and current status.
Active agents show an animated cursor and a duration that keeps counting; a
finished agent shows its final duration. Finished durations come from the
worker's log's last write, since the final heartbeat rewrites every updated_at;
the supervisor line shows the whole-run duration from the earliest worker start
to the latest finish. Active agents show The OMP bridge writes supervisor and worker heartbeats every
two seconds; a heartbeat older than 15 seconds is stale. Runs created before
heartbeat support fall back to worker PID and OMP session activity. `tesselate
status` without `--watch` prints one snapshot. This view is read-only and does
not require a credential.

Reviewer workers may print progress before their final JSON response. Tesselate
parses only a final JSON object or fenced JSON response and rejects trailing
non-JSON output. If a worker ended without a valid final response, `/feature
resume` archives the old log as `<label>.log.attempt-<timestamp>` and starts a
fresh attempt for that role. Provider failures such as usage limits are included
in the pause message.

Workspace inspection reports both `capture_ready` and `clean`. Committed work
can be captured when branch/HEAD identity matches and there are no tracked
changes or non-ignored untracked files; ignored build output and local handoffs
do not block review. Cleanup remains stricter: `clean` is false while any
ignored files remain, so deleting a worktree cannot discard local data.

```sh
tesselate uninstall omp
```

Uninstall removes only Tesselate-owned, unmodified OMP integration files; it
preserves coordinator state, credentials, project configurations, and worktrees.
Restart OMP to load an installed or removed extension.

## Documentation

- [Product and technical specification](docs/spec.md)
- [M001 milestone plan and feature workflow](docs/milestones/m001-mvp/README.md)
- [End-to-end scenario and observed results](docs/milestones/m001-mvp/f11-e2e-results.md)
- [Architecture decision records](docs/adrs/)
