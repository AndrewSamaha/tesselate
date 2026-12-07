# Retrospective: Bitwars client input action mapping

Date: 2026-12-07
Run: `7b9d8fb3-7dda-4a30-ad87-e19a55546439` (Freehand harness, `fw-deepseek-flash`)
Outcome: PR #84 delivered; validated commit `0e81eb4`, draft state lost on push.

This records what the run exposed about Tesselate and proposes concrete changes.
It is a design note, not an accepted decision. Each item lists the observed
failure, the proposed mechanism, and acceptance checks.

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

## 3. Remember approvals; keep the secret boundary

**Observed.** Two provisioning/start confirmation prompts appeared twice per
run for the same project and identical file list. This delayed each launch and
added no safety.

**Proposal.**
- Persist approval per project as `(copy paths, content hash of each source
  file, configuration hash)`. Re-prompt only when that tuple changes.
- `feature start --dry-run` prints the exact preview and exits.
- `--auto-approve` scoped to a trusted project and session; refusal is the
  default for a new tuple.
- Do not add a global `--yes`: provisioning copies ignored files and is a
  secrets boundary.

**Checks.**
- A second run with unchanged inputs starts without prompts.
- Changing `.env` or the copy list re-prompts.
- `--dry-run` never writes state or starts a worker.

## 4. Review scope and role library

**Observed.** Reviewers exceeded their brief. One integration API review spent
most of its 83 minutes on HUD tests, minimap memory, renderer code, Vitest setup,
and dependency configuration. The supplied integration briefs were also broad,
which compounded the effect. Two rounds were spent largely on missing test
completeness rather than product defects.

**Proposal.** Add first-class fields to `review` nodes:
- `scope_paths`: changed files plus named dependencies; the prompt says inspect
  only these.
- `max_tool_calls` and `max_minutes`: at the limit, return a verdict with explicit
  unverified items instead of continuing.
- `stop_if_diff_over`: return "too large; split" rather than reviewing everything.
- Include the diff, `--stat`, and changed-file list in the prompt; instruct
  reviewers to read the supplied diff rather than re-derive it with repo-wide
  `git diff`.
- Record per-review tool calls and elapsed time in the run record and status.

Alongside this, ship a small role library with brief prefixes, output schemas,
budgets, and negative examples:
- `api-seam-reviewer` — exports, call sites, duplication.
- `behavior-parity-reviewer` — changed branches, payloads, authority, cost.
- `integration-reviewer` — cross-surface evidence only; no slice re-review.
- `final-spec-auditor` — spec and plan coverage, capped tool budget.

**Checks.**
- A review exceeding `scope_paths` is rejected by the harness or reported as a
  budget violation.
- A capped review returns a valid verdict at the limit.
- Run status shows tool calls and elapsed minutes per review.

## 5. Supervisor and watchdog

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

## 6. Watch: per-agent duration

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

## Suggested order

1. Publishing refs, conventional-commit validation, explicit draft state.
2. `feature await`, status reconciliation, orphan reaping.
3. Approval memory with preview hashing.
4. Review budgets and role library.
5. Watchdog daemon, then the narrow LLM supervisor.

Items 1-4 are mechanical and testable without model calls. Item 5 can be
introduced behind a flag and validated with the same fake-worker fixtures used
by `freehand/smoke.py` and `omp/tesselate.test.ts`.
