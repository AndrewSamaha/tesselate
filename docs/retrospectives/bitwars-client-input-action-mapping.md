# Retrospective: Bitwars client input action mapping

Date: 2026-12-07
Run: `7b9d8fb3-7dda-4a30-ad87-e19a55546439` (Freehand harness, `fw-deepseek-flash`)
Outcome: PR #84 delivered; validated commit `0e81eb4`, draft state lost on push.

This records what the run exposed about Tesselate and proposes concrete changes.
It is a design note, not an accepted decision. Each item lists the observed
failure, the proposed mechanism, and acceptance checks.

## Historical Scope

The proposals and implementation status below describe the original run and
then-current assumptions, not current harness capabilities. In particular,
message polling, injecting `tesselate_check_messages`, and resuming a session
while it is thinking must not be treated as supported stock behavior. The
[revised supervision specification](../reasoning-supervisor-spec.md) supersedes
those assumptions: use invocation-boundary guidance and owned cancellation,
without changing Freehand. Historical text is retained as evidence, not silently
rewritten to claim capabilities that were absent.

## Context

The run used a driver-authored graph: planner, API adversary, behavior
adversary, design reconciler, a core implementation, parallel HUD and Stage
migrations, a combining integration task, a finalize with two reviewers, and a
final PR audit. The driver was a Freehand session invoking
`feature start|continue|resume --request -` from a shell.

Four failures dominated the cost:

1. A planning result was rejected after 20,710 characters exceeded the 4,000
   limit. No artifact path existed at the time.
2. Workers outlived the driver and failed on rate limits, DNS loss, and a
   gateway restart. Recovery was manual.
3. The publish step required checkouts, manual finalize, and post-hoc edits.
4. Reviews had no scope or budget. Reviewers ran 26-88 minutes and 46-143 tool
   calls; two integration rounds were needed mainly for test completeness.

## 1. Separate publishing from work refs

**Observed.** The integration worktree held `tesselate/<run-id>`, so
`git switch tesselate/<run-id>` in the primary checkout failed with "already
used by worktree". The PR branch was also the work branch. The PR silently
became non-draft after a later docs push. Conventional commit messages were not
enforced; task commits were readable but unstructured.

**Proposal.**
- Integration worktree stays on an internal ref `tesselate/work/<run-id>`.
- Publish by pushing the validated SHA to a human-readable remote ref without
  checking it out: `git push origin <sha>:refs/heads/feat/<slug>`. Git creates
  the remote branch; no local checkout is needed.
- Derive `<slug>` from the run goal (kebab-case, bounded length); allow an
  explicit override in the run spec.
- Publish records the branch, SHA, title, body, and draft flag. Draft state is a
  recorded attribute, not an implied consequence of a command.
- Provide `feature publish` and `feature pr-body` operations; do not require the
  driver to edit a PR description by hand.
- Validate conventional commit subject/body at task capture, so each reviewed
  slice is readable. A failed check returns one correction round; publish may
  squash only with a recorded reason.

**Checks.**
- After publish, `git switch feat/<slug>` works in the primary checkout.
- Pushing another commit does not change draft state.
- A task with a non-conventional commit cannot reach `completed`.

## 2. Blocking await and durable notifications

**Observed.** The driver exits at checkpoints and on errors, but workers are
spawned detached with their own process group. A reviewer kept running while
the run state looked stopped. The driver had to poll logs and status by hand.
A stale loopback record showed "coding · supervisor stale" after the coordinator
had marked the run stopped.

**Proposal.**
- `feature await --run-id <id> --until needs-driver|finished|error|worker-exit --timeout <s>`
  blocks until a state transition and returns JSON with the reason and exit code.
- `feature start --detach` launches a supervisor that owns the run, reaps workers
  on driver exit or timeout, and records adoption.
- Optional notification hook (`--notify <command>` or tmux/desktop) invoked on
  needs-driver, error, and completion.
- Status reconciles the loopback record against coordinator truth and reports
  `needs-driver`, `orphaned-worker`, and `stale-supervisor` explicitly.

**Checks.**
- Killing the driver during a worker does not leave a run that claims to be
  executing; the next `status` reports needs-driver or orphaned-worker.
- An `await` call returns within one second of a transition.
- A ghost record like the one in this run is repaired by status or a documented
  reconcile command, without editing SQLite.

## 3. Approvals: gate capabilities, not invocations

**Observed.** Two provisioning/start confirmation prompts appeared twice per run
for the same project and identical file list, and the start confirmation repeated
information already present in the `start` request. Resume and retry prompts
blocked an otherwise unattended driver. The interactive gates added latency and
no safety.

**Principle.** Approvals should grant a capability to a project or run, once,
and be remembered. They should not re-ask for each invocation. Most prompts in
the current flow are ceremony.

**Remove.**
- The "Start Tesselate feature ..." confirmation. The `start`/`continue` request
  is the approval. Print the resolved scope, base, workflow, and validation
  command in the result and in `status`.
- Interactive resume and retry prompts. Represent these as recorded states with
  explicit `--resume` / `--retry` actions named in the error message and surfaced
  by `feature await`, so a driver can act without answering a question.
- Repeated approval of the same provisioning file list for the same project.

**Keep, as remembered capabilities.**
- **Provisioning:** approve the `(copy paths, per-file content hash,
  configuration hash)` tuple once per project. Re-prompt only when the tuple
  changes. `--dry-run` prints the preview without approving.
- **Publish:** authorize pushing and opening a PR for a run. Gate stays because
  publishing is outward-facing and irreversible; pre-authorization is a field on
  the run, not an interactive question.
- **Destructive cleanup:** discarding a worktree with uncommitted changes or
  removing a retained task checkout. `--force` is explicit and recorded.
- **Human `choose` nodes:** a decision the graph author explicitly delegated to a
  human. These are intentional and should remain; they are not incidental prompts.

**Implementation.**
- Store approvals keyed by project and capability, with the approving actor, time,
  and the hashed tuple that was approved.
- A new tuple is refused by default and reported by `await` as
  `needs-approval`, so an unattended driver can decide or surface it.
- `status` shows granted capabilities and any pending approval request.
- Do not add a global `--yes`. Provisioning copies ignored files and remains a
  secrets boundary; publish and destructive cleanup remain irreversible.

**Checks.**
- A second run with unchanged inputs and an approved project starts without prompts.
- Changing `.env`, the copy list, or a configuration hash re-prompts.
- `--dry-run` prints the preview and writes no state.
- Publishing without the capability fails with a `needs-approval` result and
  leaves the run resumable.
- A human `choose` node still waits for and records a human decision.

## 4. Review scope: steer with roles, not hard stops

**Observed.** Reviewers exceeded their brief. One integration API review spent
most of its 83 minutes on HUD tests, minimap memory, renderer code, Vitest setup,
and dependency configuration. The supplied integration briefs were also broad,
which compounded the effect. Two rounds were spent largely on missing test
completeness rather than product defects.

Hard limits (`max_tool_calls`, `stop_if_diff_over`, path allow-lists) are the
wrong default here. Hitting them turns a judgment problem into a recovery
problem, and the run stops without a verdict. Prefer nudges: a better brief, a
visible budget, and a steering channel. Hard limits only where the cost is
unbounded or the action is irreversible.

**Proposal: role library, not enforcement.**
- Ship preset roles with a brief prefix, expected evidence, an output schema,
  suggested budgets, and negative examples ("do not inspect lockfiles, dependency
  setup, or unrelated tests").
- Initial roles: `api-seam-reviewer`, `behavior-parity-reviewer`,
  `integration-reviewer`, `final-spec-auditor`.
- `tesselate templates` can list them; a graph can reference one by name, and the
  role text is inlined into the review brief. Nothing changes about the coordinator
  contract.
- Give each review a **soft budget** in its prompt and record usage in status. At
  the soft limit the prompt asks for a verdict plus explicit unverified items,
  rather than terminating the process.
- Include the diff, `--stat`, and changed-file list in the prompt; instruct
  reviewers to read the supplied diff rather than re-derive it with repo-wide
  `git diff`.
- Keep a hard stop only for path safety (for example, refusing to read secrets)
  or an explicitly chosen `hard_stop` flag. Document recovery: the run pauses in
  `review`, the driver can widen the scope, replace the role, or accept a partial
  verdict with recorded unverified items.

**Checks.**
- A role-based review with the same diff uses materially fewer tool calls than
  the broad brief used in this run.
- A review that exceeds its soft budget still returns a valid verdict and lists
  unverified items.
- An explicit hard stop leaves the run resumable with one documented action.

## 5. Steering a worker that goes off course

**Gap.** Tesselate has durable `messages.send`/`read` and human requests, but the
worker prompts never mention messages, and running workers are not resumed
sessions: `launch` spawns a fresh process and only reuses a completed attempt if
its log has a usable final result. There is no way to say "you are reviewing
outside your scope; return a verdict now" to a live worker.

**Proposal: make steerability explicit.**
- Every brief ends with a short protocol: check `messages.read` at the start of
  each tool loop and obey a control message (`NARROW_SCOPE <paths>`,
  `STOP_AND_REPORT`, `RETURN_VERDICT`), acknowledging it in the final summary.
- The driver or supervisor can `feature steer --run-id --label <worker> --message <kind>`
  which writes a message through the existing message store and records an event.
- For the Freehand harness, a preferred implementation uses session affinity:
  resume the worker's Freehand session with an appended instruction instead of
  spawning a new process. That is better than prompt polling because it reaches
  the model even when it is already mid-thought. Record the session id on the
  worker so resume is possible.
- Status shows unread control messages and whether a steer was acknowledged.
- A steer is advisory for in-flight work, except that `STOP_AND_REPORT` makes the
  wrapper terminate the process and keep its log for recovery.

**Checks.**
- A worker finds and acknowledges a queued `NARROW_SCOPE` message without restart.
- A `STOP_AND_REPORT` leaves a resumable task and a readable partial result.
- Steering produces one event and no duplicate work.

## 6. Supervisor and watchdog

**Observed.** Transient failures (HTTP 429, DNS loss, gateway restart) killed
workers that had already produced useful output. The driver had to resume
manually and decide whether to retry. Nothing watched for slow or stuck reviews.

**Proposal: deterministic watchdog first.**
- Own the run while attached; detect worker exit, rate-limit codes, and provider
  connectivity failures.
- Retry transient failures with backoff; switch to a configured fallback model
  from an ordered list on rate limits.
- Reap or adopt orphaned workers; enforce per-task budgets; escalate on exhaustion.
- Emit await transitions and notification hooks.
- This layer is small, testable, and would have handled most failures here.

**Proposal: narrow LLM supervisor second.**
- Input: compact digest (phase, active workers, last events, budgets, errors).
- Allowed actions only: retry, narrow scope, switch model, ask human, stop.
- Every action logged; no scope expansion; separate token budget.
- Starts disabled and is enabled per project.

**Checks.**
- Simulated 429 and gateway-down produce a retry or fallback, and a recorded
  event, without driver involvement.
- Watchdog cannot expand scope or approve provisioning.
- An LLM supervisor action set is enforced by the tool schema, not the prompt.

## 7. Watch: per-agent duration

**Observed.** The watch view showed only the run's status, so a long review could
not be distinguished from a run that was simply old without inspecting logs.

**Implemented in `453de57`.**
- Each agent line has an elapsed-time column.
- A live agent counts up from its recorded `started_at`.
- A finished agent's duration comes from its log's last write. The final heartbeat
  rewrites every worker's `updated_at`, so heartbeat timestamps cannot give a
  finish time.
- The supervisor line shows the whole-run duration: earliest worker start to the
  latest finish (or now, while active).
- `cargo test --lib status` covers the duration column and whole-run duration.

**Residual.** A worker's log write can lag its actual exit by a moment, and a
failed attempt whose log was renamed for retry gets no per-attempt duration.
Recording `finished_at` at worker completion would make this exact; that change
also removes the need to derive run duration from logs.

## Lifecycle papercuts found in the run

- Validation logs written inside the integration checkout made it dirty and
  blocked finalize. Write run logs outside the checkout, or ignore them.
- A migrations batch did not set the graph output, forcing a manual empty append
  batch to finalize. `feature continue` should report that no output is set
  before the run reaches a checkpoint.
- A stale loopback record was trusted by status over the coordinator. Status
  should prefer coordinator status and label disagreements.
- Reviewer and coder session checkouts accumulated as Git worktrees; 21 remained
  for this run. `workspace clean` handles tracked workspaces but not detached
  planning/reviewer checkouts. Add a prune command that removes checkouts for
  terminal runs while keeping logs and artifacts.
- The advisory artifact fix worked, but the limit and format are only in the
  prompt. Enforce both at the node schema when a graph is parsed.

## Implementation status

Implemented in `045be3d`:

- **Publish:** `feature publish` / `approve-publish` push a validated SHA to a
  human-readable branch without checking it out; draft state and the branch are
  recorded on the run.
- **Await and reconcile:** `feature await` blocks on durable state; `feature
  reconcile` reports or clears a stale record with no live supervisor or worker.
- **Approvals:** provisioning and publish are remembered capabilities keyed by
  file or target hashes. The start confirmation and interactive resume/retry
  prompts are gone; `resume` takes an explicit `retry` flag.
- **Roles and review scope:** `role_preset` on review nodes, a preset library,
  soft budgets with warnings, and `--stat` plus changed files in the brief.
- **Steering:** `feature steer` writes durable control messages; Freehand workers
  get a `tesselate_check_messages` tool and a control protocol in their brief.
- **Supervision groundwork:** conventional-commit validation at capture,
  resumable duration expiry, `feature prune` for a finished run's worktrees, and
  a `needs-driver` label in watch.
- **Watch:** per-agent and whole-run durations.

Still open: notification hooks, automatic retry and model fallback for transient
provider failures, network-safe message delivery, and the narrow LLM supervisor.
The session-affinity delivery option for steering remains a design choice for
Freehand.

## Suggested order

1. Publishing refs, conventional-commit validation, explicit draft state.
2. `feature await`, status reconciliation, orphan reaping.
3. Approval memory with preview hashing.
4. Role library and the `--stat`/diff review prompt, then the steering channel.
5. Watchdog daemon, then the narrow LLM supervisor.

Items 1-4 are mechanical and testable without model calls. Item 5 can be
introduced behind a flag and validated with the same fake-worker fixtures used
by `freehand/smoke.py` and `omp/tesselate.test.ts`.
