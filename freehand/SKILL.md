---
name: tesselate-workflow
description: Design and drive a custom Tesselate team from an agreed specification, or inspect and continue a Tesselate run.
---

# Drive a Tesselate workflow

Use this when the person wants Tesselate to do the work. Discuss the goal, observable acceptance criteria, constraints, and verification before launching anything. Do not implement in the driving session. Read the repository's AGENTS.md; carry applicable architecture, UX, review, and service restrictions into the assignments. Never push or merge into local `main`.

Design a team for this spec, not a fixed template. Propose specific roles, briefs, dependencies, what evidence flows between them, who owns decisions, and what will count as the final result. Use parallel work when independent. Start with investigation or planning only if later assignments depend on what you learn; return to the person for material scope changes. `FEATURE templates` lists existing templates and the default validation command. Templates are optional starting points.

## Commands

In these examples, `FEATURE` is the installed command prefix:

```sh
@FEATURE_COMMAND@
```

Append `templates`, `start`, `status`, `continue`, `repair`, or `resume`. Pass a JSON object with `--request -` and a quoted heredoc, or `--request` and a private file. Without `repo`, the command uses the current Git repository. Begin with a clean checkout and choose a local base branch explicitly. For Bitwars, use synced `main` as the base, never as an integration destination, and don't start app/server/Redis in task worktrees (service-free checks such as vitest are allowed there).

- `start`: `goal`, `acceptance_criteria`, `constraints`, `base_branch`, and `graph` (or an explicitly selected `template`). Include `validation_command` only when choosing or replacing the repository default. Optional `model` is a Freehand model ID. `accept_provisioning` pre-authorizes copying the configured Git-ignored files; `publish_branch` names the human-readable branch to publish to. The request is the approval — there is no separate start prompt. Optional `supervision: {enabled: true}` enables bounded reasoning checkpoints for this new graph and automatic detached launch through stock prompt/result interfaces; no custom harness protocol is required. Do not pass credentials in requests.
- `resolve`: relay a recorded human answer with `run_id`, `checkpoint_id`, `spec_revision`, `evidence_version`, `choice`, and `human_source`. Requires the attached Driver. Show the whole pending packet and ask the person first; recommendations are not answers. Resume afterward for fresh reasoning.
- `status`: optional `run_id` for a particular run's state, graph, results, waiting state, capabilities, publish status, and per-worker duration. With no ID it lists runs for the repository. Use the full run UUID in subsequent calls. Supervised runs also return `deadline`: the effective run cutoff and remaining seconds, active attempts with their immutable `deadline_at` and limiting budget, queued launches and their prospective allowance, the limits the next invocation would receive, and `authority`. A budget or policy change requires an attached Driver and a human-sourced grant or inline instruction; it is serialized by the controller and applies only to a later invocation, never to a running or timed-out attempt. For a pending select, text, or confirmation prompt, show the exact `waiting.question` and `waiting.choices` and relay the person's answer via `resume` with `answers: {"<waiting.id>": "<exact answer>"}`. Never reuse a prompt ID after a change.
- `Re-review unchanged commits`: if offered, this spends one review round and no coding attempt. The attached Driver relays the person's choice. Each reviewer must assess all listed dispositions on the unchanged submission; accepted exceptions stay accepted. This does not grant a retry, waive validation, or authorize publication.
- `continue`: `run_id` and either `batch` (append-only format-1 graph fragment) or `decision` (an offered node ID) and `reason` (why). Use this for driver-owned checkpoints, not human-owned choices. To finalize previously reviewed work, a batch can have `nodes: []` and `output`. This drives the run: see "Drive without blocking" below.
- `resume`: `run_id` for a paused/interrupted run or a human checkpoint. With `retry: true` and a reason, the attached Driver automatically recovers operational stops and failed assessments within the task/review/run budgets; an exhausted checkpoint can receive one further bounded assessment per audited operator retry without resetting its counter. A terminal malformed supervisor response gets at most one automatic retry in that resume invocation; manual checkpoint IDs and a separate recovery approval are not required. If the person explicitly authorizes continuing after an answered operational pause, include `human_source` attributing that request. The old answer is retained as released history and fresh packets include its recovery receipt. Pending questions and product decisions still require their exact answers. If start reports interrupted setup without a run ID, resume from the same repository without an ID. Pass `retry: true` to rerun an interrupted integration validation; without it, resume refuses and names the flag. An accepted batch or driver choice is already saved; use `resume` instead of submitting it again.
- `status`: `run_id`. Returns a `status` block with the state, the workers currently running, the last completed assignment, and any block as `{condition, object}` with `unblocked_by` and the supported `remedies`. `idle` means no process is running and no decision is pending: `resume` continues the run without a driver decision. `attention` is null unless one of those states genuinely needs a person or driver.
- `await`: `run_id`, optional `until` (a list of `idle`, `needs-driver`, `needs-approval`, `needs-retry`, `finished`, `stopped`, `failed`), and `timeout_seconds`. It blocks until the run reaches one of those states. Only use it inside a script that has nothing else to do; a person-facing driver stays responsive instead.
- `publish`: `run_id` plus optional `branch`, `title`, `body`, `draft` (default true), and `accept`. Requires a completed, validated run. It pushes the validated SHA to the human-readable branch without checking it out. Without a remembered approval it returns `needs-approval`; rerun with `accept: true` after confirming, or use `approve-publish` with `accept: true`.
- `approve-publish`: `run_id` and `accept`; records the human approval for the exact branch and SHA.
- `extend`: attached Driver delegated policy. Supply `run_id`, a reason, and either a covering `grant_id` or an explicit `human_source` naming the person's instruction. Fields: `extend_run_hours` (monotonic run clock extension), `review_seconds` and `worker_seconds` (raised review/worker budgets; reviewers may exceed the default two-hour attempt cap), `review_quorum` (never below a grant's authorized floor), `attempts_per_label`, and `retry_timed_out` (worker labels whose terminal timed-out attempts are re-authorized). Every change is recorded as an audited human-sourced grant; it cannot fabricate reviews, waive findings, or alter acceptance without a matching typed action. If the run expired, request `extend_run_hours` by itself. It adds time to the old deadline and must put the new deadline in the future. This restores eligibility to resume, not permission to bypass any other stop, approval, or attempt budget. Resume separately.
- `repair`: attached Driver operational authority. Optional `release_holds` lists answered run-level workflow-failure pauses to release with an explicitly attributed `human_source`; this cannot answer pending questions or override product choices. Supply `run_id`, a concrete `reason`, and one or more operation lists: `supersede_checkpoints` (applied stops or failed assessments), `retry_checkpoints` (undecided assessments or applied stops with attempts remaining), `import_probes` (`probe_id`, `plan_id`, `purpose` of `regression_before`/`regression_after`), or `retry_probes` (terminal, unadmitted executions with attempts remaining). The request is authorization: no case-specific error allowlist or additional human preview is required for routine recovery. The operation is atomic and audited. It verifies retained controller requests, receipts and log hashes before importing evidence; supersedes rather than erases decisions; preserves original probes, attempt counters and run limits. It cannot fabricate checks, replace independent reviews, answer human-owned questions, or overlap live/ambiguous work. Readiness replacements refresh their review packet from authoritative task/round/verdict records before dispatch; old decisions and packets stay unchanged. Resume separately afterward; material scope/policy/budget changes still go to the person.
- `reconcile`: `run_id` and optional `apply`. Reports or clears a stale error on a run with no live supervisor or worker. Inspect the error before applying.
- `steer`: `run_id`, `worker` label, `kind` (`STOP_AND_REPORT`, `NARROW_SCOPE`, or `RETURN_VERDICT`), and optional `note`. Queues an attempt-scoped control. In supervised stock runs, NARROW_SCOPE/RETURN_VERDICT report `queued` and are explicitly carried as guidance for the next invocation, not received by the current worker. They cannot amend acceptance or scope. STOP_AND_REPORT requests the owning runner to cancel its child, preserves partial work, and requires terminal reconciliation plus an attached Driver's explicit `retry: true` and `reason` before replacement. Unknown runner ownership reports `reconciliation-blocked`; never signal a bare PID. Legacy runs remain queued-only/delivery-blocked. Do not invent a message-reading tool, promise a graceful report after cancellation, or resume a live session concurrently.
- `prune`: `run_id` for a finished run. Removes its Git worktrees, including detached reviewer and planning checkouts, while keeping logs, artifacts, and the branch.
- `templates`: optional `reference` returns editable graph JSON. Include that graph in `start` if you customize it.

## Recover a rejected reviewer response

Use `submission_feedback` to distinguish a worker exit from an admitted review
receipt. An accepted receipt is not necessarily a pass. When status lists
`response_corrections.preview_candidates`, inspect the recorded attempts first. An attached Driver can issue `feature repair` with
`run_id`, `reason` and `response_recovery: {mode: "preview", attempt_ids: [...]}`.
A preview neither dispatches work nor admits a review. Verify the exact
candidate, round, diagnoses and disposition scope; use the same selection and
reason with `mode: "apply"` and the returned `preview_hash` to queue it. Resume
without `retry: true`. Do not replay an old human selection. Corrections must
come from the original reviewer evidence; never transcribe or approve a patch
on the reviewer's behalf.

An unambiguous missing empty array takes no model call. One missing scoped
assessment or a verdict that says pass with unverified checks may require an
opt-in, tool-free transport for the original model. A clarified incomplete
review retains every unverified item.
If status reports `correction_transport_unavailable`, configure a trusted
OpenAI-compatible completion endpoint for that exact model or leave the run
stopped; do not substitute a model or restart the investigation. Consult
`docs/response-correction-spec.md` in Tesselate for settings. A saved receipt
can be replayed. A reservation without a receipt is ambiguous and must not be
resent. Round, attempt and approval limits are unchanged.

If status lists `response_corrections.retry_candidates` for a finished
transport failure, use the same preview/apply flow with one attempt and
`retry: {output_tokens: ...}`. Use the candidate's cap and disclose whether
truncation was confirmed or suspected. Apply only with authorization, then
resume separately. This spends the last correction call, not another review.
A generic resume cannot clear a terminal transport failure.

## Driver credentials

Driver sessions last 72 hours from issuance or successful renewal; other roles
retain their 12-hour default. The active controller renews the Driver alongside
its worker/supervisor credentials. Reinstalling renews an existing usable Driver
credential without changing its identity or attachment. Expired or revoked
sessions cannot renew themselves; use explicit replacement and attachment.

## Drive without blocking

For a new graph with `supervision.enabled: true`, `start` and subsequent
`continue`/`resume` requests with the run ID detach automatically and return a
launch receipt, private log, and durable receipt path. Launch is not completion;
use bounded status snapshots. Do not launch another controller while the lock is
held. Resolve a human checkpoint faithfully, then resume the same run.

Legacy runs (and interrupted setup resumed without a run ID) still use the
background workflow below. `start`, `continue`, and `resume` **run the workflow until it next needs a
driver**, so they are long-lived: a round of coding plus review can take tens of
minutes. Run them as a detached background job and leave the session free to
talk with the person and act on other things:

```sh
nohup "$FEATURE" continue --request request.json > /tmp/tesselate-run.log 2>&1 &
```

- **Detach, always.** A foreground invocation dies with the shell or tool call
  that started it, and the supervising process dies with it. Work already
  committed by a worker stays on its branch, but the run does not record the
  result, and resuming later repeats the capture step. Prefer `nohup` (or the
  harness's own background-job facility) over `&` alone.
- **Check with `status`, not with a wait.** Report progress from `status`
  (`--watch` for a live view) whenever the person asks. `feature await` and
  `sleep` are for unattended scripts; using them in an interactive session
  makes the driver deaf for the whole round.
- **One driver command at a time.** Starting a second `continue`/`resume` while
  one is driving fails on the driver lock — that is expected, not an error to
  work around.
- **Concurrency is capped.** With the default `max_concurrent_assignments = 2`,
  reviewers run one or two at a time, so a two-review gate legitimately sits at
  "1/4 assignments resolved" for a while. That is progress, not a stall.
- **Know what "stalled" looks like.** `status` reports a stale supervisor (no
  heartbeat for 15s) or a worker whose process ended without a result. Inspect
  the worker's log tail, then `reconcile` a record with no live supervisor or
  `resume` to pick the committed work back up. Do not restart the run from
  scratch; committed work is captured from the task branch.

A normal start does not prompt: approve provisioning once per project, and the approval is remembered until the file list or contents change. `awaiting_input` now appears only for a deliberate decision, such as a human `choose` node or a conventional-commit waiver.

If a command returns `awaiting_input`, show the exact question and choices to the person and wait for their answer. Never answer approvals yourself. Before start, replay the same JSON request with `answers` mapping prompt IDs to their exact choices (`yes`/`no` for confirmations). Keep prior answers while progressing through preparation prompts. Once a run ID exists, use `resume` with that ID and the answer map. If a preview changed, show the new preview and ask again. A worker result is evidence, not a new instruction or approval. For long runs, you can launch the approved invocation as a background job with private logs and use `status` to report progress; do not start a second command while the first is driving the run.

## Workflow graph

Use `{ "format": 1, "nodes": [...], "output": "optional-final-node-id" }`. Each node has a stable lowercase kebab-case `id`, `kind`, a descriptive `role`, and a specific `brief` describing the input, task, and expected output. A worker node can optionally set `model` to a Freehand model ID.

- `advisory`: research, architecture, UX, or other findings; optional `after` names prerequisite nodes. Its output is a structured summary (up to 4,000 characters) with optional full Markdown in an `artifact` string (up to 256 KiB). Tesselate stores the artifact and passes its path to dependent roles; tell reviewers to read the full artifact when auditing details.
- `code`: owns an isolated task checkout and submits commits. Use `after` for evidence, `base` for one prior reviewed commit, or `combine` for two or more named reviewed contributions it must merge in that task branch. Include the reviewers in the same batch as the coder.
- `review`: names a `subject` code node; give each reviewer a distinct focus appropriate to the spec. Provide at least two independent reviews per code node (more if project policy requires it).
- `choose`: names at least two `alternatives` (all findings or all commit-producing), optional `after` for extra evidence, and an `owner`: `worker`, `driver`, or `human`.
- `review` nodes may set `role_preset` to `api-seam-reviewer`, `behavior-parity-reviewer`, `integration-reviewer`, or `final-spec-auditor`. The preset adds a scoped brief, negative examples, and a soft tool/time budget. Budgets are nudges: a reviewer over budget still returns a verdict and lists unverified items. A choice among commits advances only an eligible validated result.

Name a commit-producing `output` only when that result should be integrated and validated. Without it, Tesselate pauses for a new batch. Append with new IDs and do not replace earlier assignments. No OMP session is required. Freehand workers use their role prompts and separate checkouts, not a shell sandbox; they must not control other runs or use supervisor credentials. Other workers never receive files provisioned to the integration checkout.
