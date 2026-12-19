# Bounded response correction and recovery

Status: implemented for supervised Freehand reviews. 2026-12-18.
Pre-correction baseline: `97fa8a5`. The live Bitwars run was only previewed.

Related: [Recovery and traceability, W2](recovery-and-traceability-spec.md),
[review contracts](contracts.md), [reasoning supervisor](reasoning-supervisor-spec.md).

**Do not repeat an investigation to repair the shape of its answer.** A response
correction is neither a worker retry nor a new review round. It can express a
judgment already made by the original reviewer; it cannot supply missing work.
For the live incident, see [Recover Bitwars round 6](#recover-bitwars-round-6).

## Why this needs a separate mechanism

On 2026-12-18 two independent reviewers exited normally after 67 and 74 tool
calls. Both reported a pass. Neither review was admitted. One omitted an empty
array. The other justified an accepted exception in prose but omitted its
numbered assessment. They used about 5.3 million reported input tokens including
cached input, and 237,000 output tokens. Neither reran integration validation.

Before this change, `launch` in `omp/tesselate.ts` can record `invalid_output` before
`performReviews` reaches existing ID and size correction paths. A later resume
can replace the failed workers. A Boolean validation result hides the difference
between an absent array, an omitted reference and a conflicting verdict. Fixing
the prompt alone won't recover either saved attempt.

## Scope and invariants

- Implement one role-independent correction loop with role-specific schema,
  normalizations, allowed patches and evidence checks. Enable it first for
  supervised reviews, including scoped rechecks. Plan for coder reports, plans
  and supervisor assessments, but leave each disabled until its own rules and
  fixtures exist. Never repair human answers, grants or authorization decisions.
- Keep the original worker identity, role, assignment, round, ordered submission,
  specification/evidence versions, disposition snapshot and acknowledgment.
  The correction is not another independent vote. Never share reviewer outputs.
- Never infer a pass, drop a finding, weaken an unverified item, unilaterally change a verdict,
  promote accepted to fixed, create evidence, extend a deadline or spend a task
  retry to get a better answer. The native coordinator still decides admission.
- No new graph nodes, fabricated commits, custom harness protocol, direct database
  edits or silent migration of stopped runs. Existing validation, review quorum,
  independence and publication gates remain mandatory.

## Submission feedback

`submission-feedback/v1` is a role-neutral envelope: it identifies the role,
assignment and original attempt, then carries either an accepted receipt ID
or a rejected issue with a machine-readable code, optional field path, and
message. Rejected feedback may name a verified next action. Reviewers are the
first adapter; other roles continue using their existing response contracts.

Detailed `feature status` derives acceptance from a native review receipt, not
from worker exit or a validated patch. A submitted rejection or incomplete
review can be accepted without the candidate passing. An eligible reviewer
receives the rejection envelope in the bounded correction call. Tesselate does
not make an extra model call to announce receipt, and does not claim to have
notified a worker that has exited. Status checks proposed historical repairs
read-only before offering a preview; it does not offer one for every invalid
output.

## 1. One response contract

Version a machine-readable role schema. Derive prompt instructions, examples,
validation errors and repairable fields from it. Pin the schema and ordered
reference map with the request. Test the rendered examples through the same
parser, reference binder and native admission rules used in production. For
legacy requests, reconstruct the original map from verified retained inputs;
never infer order from the latest findings list.

Keep `resolved_findings` on the wire for compatibility. In prompts call these
**disposition assessments**: an entry confirms the recorded outcome, including
an accepted exception. Bind the ref to the pinned ID and outcome, not a UUID
typed by the reviewer. Render one complete example with the actual set of
required refs and placeholder reasons, not a second conflicting JSON template.
Illustrative passing shape for a two-ref scope:

```json
{
  "passed": true,
  "summary": "Both recorded dispositions are justified.",
  "findings": [],
  "unverified": [],
  "resolved_findings": [
    {"ref": 1, "reason": "State the specific code and check supporting the fix."},
    {"ref": 2, "reason": "Explain why the documented exception remains justified, not fixed."}
  ]
}
```

Example text is not evidence. A scoped pass needs one nonblank, evidence-based
reason per required ref, no duplicates or extras, no findings and no unverified
checks. A disagreement requires a finding. Uncertainty requires `passed:false`
and an unverified item, not a forced assessment. Preserve ordinary full-review
semantics: do not require a scoped pass for an unscoped review. Preserve the
existing acknowledgment envelope separately from the JSON body.

## 2. Inexpensive correction loop

Use the same pipeline at launch, resume, historical recovery and submission.
Persist the raw result and terminal receipt before processing. Distinguish a
successful process exit from an admissible response. Do not let a generic
failed-worker replacement run while correction is pending.

1. **Verify provenance.** Check the authorized manifest, acknowledgment,
   request, prompt and log hashes, terminal receipt, actor, pinned task and
   current eligibility. Reject conflicting, ambiguous, cancelled, interrupted,
   timed-out or incomplete deliveries. A missing acknowledgment is not a
   formatting problem. Reconcile uncertain process ownership before any dispatch.
2. **Parse and normalize locally.** Reject duplicate keys and ambiguous payloads.
   Initially allow just one default: an absent `findings` becomes `[]` only on
   an explicit Boolean `passed:true` with a nonblank summary, no unverified
   checks, no conflicting fields, and all remaining checks satisfied. Never
   coerce `null`, a wrong type, a missing verdict or a missing assessment. Store
   the exact transformation and original digest. Valid answers need no call.
3. **Diagnose precisely.** Return typed errors with code, JSON path, expected
   shape, observed type or missing refs, eligibility and remedy. For example:
   `missing_array /findings: absent; eligible for []` and
   `missing_assessment /resolved_findings: missing ref 5 (accepted); received 1-4`.
   Distinguish malformed JSON, bad binding, duplicates, stale evidence, policy
   failures and budget exhaustion. Do not label all failures as mismatched IDs.
4. **Request a minimal patch if eligible.** Route one bounded turn to the
   original reviewer identity and pinned model. Supply only its own original
   summary, missing ref and disposition, diagnostic and
   allowed patch shape. Treat retained text as data. No peer verdicts, full
   transcript replay, repository access, tools, new checks or fresh analysis.
   Ask for only the missing field or the explicit clarification, not a regenerated review. Permit an explicit
   `insufficient_evidence` response, which blocks admission without pressure to
   pass. Never use another agent to ghostwrite an assessment.
5. **Validate the patch and combined result.** Allowlist the precise change.
   For a missing assessment, the reviewer selects a verbatim supporting excerpt
   from its own original answer and explicitly binds it to the requested ref.
   Verify the excerpt and binding, and reject new claims, changed refs, extra
   keys or edits to other fields. Re-run all schema, size, scope, actor, commit,
   delivery and native review checks. No automatic extraction of prose as a
   vote. Recheck eligibility under lock immediately before admission. When an
   otherwise well-formed pass contains unverified checks and no findings, only
   the original reviewer can confirm an incomplete verdict with `{"passed":false}`.
   Tesselate rejects a renewed pass, additional fields and changes to the original
   evidence. It never deletes the unverified items or unilaterally flips the bit.
6. **Retry only correction errors.** Return targeted feedback within the same
   budget. Stop immediately on insufficient evidence, changed judgment, stale
   state, unsupported capabilities or ambiguity. Preserve partial work. Offer a
   separately authorized substantive follow-up under the normal review policy
   if necessary. Never fall through to a fresh investigation automatically.

Example request to the second reviewer:

> Your original summary discusses ref 5, the accepted documentation exception,
> but your numbered assessments stop at 4. If your earlier text supports that
> disposition, return only `{"ref":5,"reason":"<exact excerpt from your summary>"}`.
> Otherwise return `{"insufficient_evidence":true}`. Do not perform new work,
> change your verdict or describe the exception as fixed.

### Budgets and transport

Default to at most **two model calls per original response**, one per turn,
4,096 input tokens and 512 output tokens per call, and 90 seconds total elapsed
correction time. Make limits configurable, persisted and subordinate to remaining
run and resource limits. Preflight the complete packet; do not silently truncate
evidence. Deterministic normalization costs zero model calls. A restart, a new
error type or a nested size/ID repair must not reset or multiply the allowance.
Use one shared counter for format repair; preserve stricter existing limits.
Charge actual usage and concurrency, not coder, full-review, per-label execution
retry or round budgets. Preserve the already-spent original attempt.

The stock Freehand CLI does not advertise tool denial or hard output limits.
Tesselate does not resume a long Freehand transcript or launch another agent
for a correction. The opt-in transport uses one directly configured
OpenAI-compatible Chat Completions request with no tools or tool executor,
`n:1`, `stream:false`, and `max_tokens` set to the pinned budget. Preflight
bounds the UTF-8 packet bytes plus room for framing, and reported token usage
above budget is ineligible. The endpoint must honor the token cap and identify
the same model in its reply. Redirects and tool-call responses fail closed.

Configure the controller environment, not a worker or a feature JSON request:

| Variable | Purpose |
| --- | --- |
| `TESSELATE_CORRECTION_MODEL` | Exact model ID in the retained worker result. |
| `TESSELATE_CORRECTION_URL` | Trusted HTTPS Chat Completions URL. Plain HTTP is accepted only on loopback. |
| `TESSELATE_CORRECTION_API_KEY` | Optional on loopback, required on HTTPS. Supply via the environment, not the command line or logs. |
| `TESSELATE_CORRECTION_PROVIDER_MODEL` | Optional explicit route for the same model if the provider uses a different ID. Do not substitute models. |
| `TESSELATE_CORRECTION_CALLS`, `TESSELATE_CORRECTION_INPUT_TOKENS`, `TESSELATE_CORRECTION_OUTPUT_TOKENS`, `TESSELATE_CORRECTION_SECONDS` | Lower the default ceilings for new plans. They do not reset plans already queued. |

Correction configuration is stripped from ordinary worker environments. A
missing route reports `correction_transport_unavailable` without reserving a
model call. Configure the route and resume the existing plan. If a reserved
call has no receipt, stop on ambiguity rather than resend it. This release does
not provide an automatic full-review fallback for a terminal correction.

## 3. Ledger, operator controls and diagnostics

Store an append-only correction record linked to the immutable original attempt.
Include the requester and reason, pinned identities and versions, source hashes,
diagnostics, normalization or patch, correction request/receipt and artifact
hashes, budget use, validation outcomes, final response hash and review ID.
Keep private material in protected artifacts, not status output. Preserve
`invalid_output` on historical attempts. Native admission must explicitly accept
verified derivative evidence tied to the original eligible delivery; changing a
projection flag or claiming a new successful worker is not recovery.

Persist `pending -> reserved -> received -> validated -> admitted` or `blocked`.
Derive an idempotency key from original attempt, response hash, scope, schema
and correction ordinal. Reserve before launch. Reconcile receipts after a crash;
never redispatch ambiguous work. Replay a saved result without a new call.
Enforce one accepted verdict per reviewer per round. Reuse the ordinary review
submission path, including its artifact links and readiness packet. A successful
correction for one reviewer survives failure or restart of the other.

For new eligible answers run the loop automatically. For historical failures
require explicit attached-Driver selection and reason. Extend `feature status`
with per-attempt errors, proposed remedy, remaining budget and activity. `feature repair`
supports the following operations:

- `response_recovery: {mode: "preview", attempt_ids: [...]}` with `run_id` and
  `reason`: read-only eligibility, exact scope, expected transformations, calls,
  blockers and a digest binding those inputs. No dispatch or admission.
- `response_recovery: {mode: "apply", attempt_ids: [...], preview_hash: "..."}`
  with the same `run_id` and `reason`: verify the preview under the driver lock,
  reject drift, atomically queue only selected eligible repairs, and return an
  audited receipt. Replays return the same receipt. Do not launch workers here.
- For a stopped transport failure already in the correction ledger, use the
  same `response_recovery` operation with exactly one attempt and a
  `retry: {output_tokens: <integer>}` field. Status lists verified options in
  `response_corrections.retry_candidates`. Preview separately, then apply with
  the same parameters and `preview_hash`. Neither command calls the model.
- `feature resume` processes queued corrections before worker replacement. It
  must not retry a blocked reviewer implicitly. Preserve detached execution,
  existing approval boundaries and exact-commit validation. Document these
  operations in the bridge, CLI contracts and installed driver skill together.

Aggregate by role, schema, diagnostic and remedy: invalid responses, zero-call
normalizations, correction calls, success per turn, escalations by cause,
latency, input/cached/output tokens and reported cost (unknown is not zero).
Report full redispatches separately. Do not count a queued repair as success,
a correction as another reviewer, or estimated savings as measured usage.

## Recover Bitwars round 6

### Snapshot and safe checks

As of 2026-12-18 the attached Driver had already relayed `Re-review unchanged
commits`. The run stopped with no live workers, no pending question, zero
admitted round-6 reviews and no integration validation. **Do not replay the old
approval, start round 7 or use a blind resume.** A normal resume on `97fa8a5`
may rerun the investigations. Keep the run stopped on the old installation; upgrade before applying a repair.

| Identity | Value |
| --- | --- |
| Run | `ed80df87-393f-43f7-b279-a1008ae67c55` |
| Foundation task | `ecf34205-3cce-436b-bd45-c16843957c39` |
| Full round 5 | `567aa66e-bbc5-4217-b4e9-ecf1ffc379de` |
| Scoped round 6 of 7 | `6ffb789c-9ed0-4998-b491-9ce63648102e` |
| Unchanged head | `b0fc6be45d76bbc6ce769a39886089745a2058d6` |
| Reviewer 1 attempt (label index 0) | `cc837578-bfe7-405c-9f20-b8c9849541d7` |
| Reviewer 2 attempt (label index 1) | `ee9d8d35-9940-4cde-b319-be8654140ebd` |
| Last reported deadline | 2026-12-21 15:27 UTC; verify before acting |

Read Bitwars `AGENTS.md`, `docs/tesselate-workflow.md` and the installed
`tesselate-workflow` skill. The following is read-only:

```sh
cd "$HOME/Development/bitwars"
T="$HOME/Development/tesselate/target/debug/tesselate"
STATE="$HOME/Development/.tesselate"
RUN=ed80df87-393f-43f7-b279-a1008ae67c55
printf '{"run_id":"%s"}\n' "$RUN" | "$T" --state-dir "$STATE" feature status --request - |
  jq '{run_id,state,driver_attached,running:.status.running,blocked:.status.blocked,waiting,validation_passed,output:.graph.output}'
```

Preserve the private `workflow-foundation-reviewer-*-round-6-*` logs, requests
and receipts under `$STATE/omp-runs/$RUN/`. Both log hashes matched their
receipts at inspection. Use the attempt IDs, not filenames or session names,
as identities. Do not commit these artifacts, edit the ledger or projection,
clear the error to bypass review, or hand-enter either missing field.

### After installing the updated coordinator and bridge

1. Pass the fixtures below, rebuild and install the matching coordinator, bridge
   and skill. Recheck status. Stop on different scope, active or ambiguous work,
   changed evidence, another driver, expiry or a new human question. Resolve
   authorization or deadline issues separately; this spec grants no approval.
2. As attached Driver, preview recovery of the two attempt IDs above with reason
   `Recover retained round-6 scoped assessments without repeating review`.
   Require the same six ordered commits as round 5 and the same five dispositions:
   tick cost, web migration, braking redirect and damping fixed; documentation
   exception `f5ebc143-c8c1-4c77-a156-ee726c656425` accepted, not fixed.
3. Expect **reviewer 1: zero calls**. The explicit pass contains assessments
   1-5. Normalize only the missing `findings: []`, then validate. Expect
   **reviewer 2: one targeted call normally**. Preserve `findings: []` and refs
   1-4. Ask that reviewer to bind its own existing justification to ref 5. It
   noted that `controller-parity.md` lacks the claimed reconciliation note;
   preserve that caveat. Never turn prose alone into a structured assessment.
4. If the preview matches, apply exactly those IDs and its fresh digest. Check
   the receipt. Resume the same supervised run once, with no old answers or
   blanket retry. Inspect bounded status snapshots, not another controller.
   On interruption reconcile the queued operation before any retry. If one
   response is blocked, retain the other and stop. If transport or evidence is
   unavailable, discuss a separately authorized reassessment of only the blocked
   reviewer on the same candidate and round, subject to remaining budgets.
5. Verify two independently admitted assessments of all five refs, preserved
   original attempts, unchanged head, five coding attempts and six review rounds.
   Verify the accepted exception is still accepted. Let the coordinator decide
   foundation completion. `movers` is the final graph output, with three reviews;
   controller validation via `node scripts/validate-entity-acceleration.mjs` on
   the integrated SHA and readiness still follow. Publication needs separate
   approval. The Driver does not run worker checks or adjudicate findings.

The read-only preview and the guarded apply can use the same request generator.
Run from Bitwars using the variables in the status example above:

```sh
recovery_request() {
  jq -nc --arg run "$RUN" --arg mode "$1" --arg hash "${2:-}" '
    {run_id:$run,reason:"Recover retained round-6 scoped assessments without repeating review",
     response_recovery:{mode:$mode,attempt_ids:[
       "cc837578-bfe7-405c-9f20-b8c9849541d7",
       "ee9d8d35-9940-4cde-b319-be8654140ebd"]}}
    | if $mode == "apply" then .response_recovery.preview_hash = $hash else . end'
}
recovery_request preview | "$T" --state-dir "$STATE" feature repair --request -
```

After verifying the preview, pass its exact digest to `recovery_request apply
"$PREVIEW_HASH"`, pipe it to the same `feature repair` command, and inspect the
queued result. Then issue `feature resume --request -` with just `run_id` and
any required deployment environment. Do not combine repair and resume in an
unattended script. Reviewer 1 can be admitted even if Reviewer 2 is blocked on
a missing transport; do not rerun Reviewer 1 while configuring that route.

## Recover the Bitwars Movers verdict

Foundation round 6 was recovered successfully. A later Movers review on
`67bb904a5452d1bed53468a9f3c072002357ef54` saved two rejections in round 1.
The third response (`c5516613-75ab-4011-bd11-d9c15d275e8b`) reported a pass
alongside three unverified checks. No verdict was admitted for that attempt.

The first clarification call failed after reporting 512 output tokens (its
configured cap). The older receipt has no finish reason. With the updated
coordinator and bridge, detail status should show `pass_with_unverified` at
`/passed`, and a retry candidate with `suspected_output_truncation`, ordinal 2.
Verify the run is still stopped, the candidate and attempt match, there are two
admitted peer verdicts, the Driver is attached, and the run has not expired.
If the state has advanced, do not replay this procedure.

From Bitwars, with `T`, `STATE` and `RUN` set as in the status example:

```sh
movers_retry_request() {
  jq -nc --arg run "$RUN" --arg mode "$1" --arg hash "${2:-}" '
    {run_id:$run,reason:"Authorize the remaining Movers clarification call after apparent truncation",
     response_recovery:{mode:$mode,attempt_ids:["c5516613-75ab-4011-bd11-d9c15d275e8b"],
                        retry:{output_tokens:2048}}}
    | if $mode == "apply" then .response_recovery.preview_hash = $hash else . end'
}
movers_retry_request preview | "$T" --state-dir "$STATE" feature repair --request -
```

Inspect the preview: one remaining call on the exact Movers candidate, a
2,048-token cap limited to ordinal 2, and the original receipt and review
scope unchanged. With approval, pass its exact digest to
`movers_retry_request apply "$PREVIEW_HASH"` and use the same repair command.
Then configure the route for the original model `fw-deepseek-flash-1214` and
resume with only the run ID (no old answers or generic retry flag). Verify the
new verdict receipt: a valid clarification admits an incomplete review with
all three checks intact, not a pass. The two peer verdicts and their findings
still stand. No manual verdict edits, no replay of Foundation approval, and
no new review round for clarification. If the last call fails or becomes
ambiguous, report the blocker; do not resend or replace the reviewer.

## Release tests

Use sanitized fixtures preserving the real answer shapes, not live logs,
credentials or transcripts. Use isolated stock-style workers with the real
coordinator, bridge, persisted attempts and review admission. Cover both fresh
answers and a stopped pre-upgrade run. No live run is a test fixture.

| Case | Required observation |
| --- | --- |
| Rendered pass, rejection, accepted and unverified examples | Prompt, parser, binder and native rules agree; valid outputs need no calls. |
| Reviewer 1 omission | One audited default, zero calls; null, false, conflicting, duplicate-key or incomplete payloads cannot use the default. |
| Reviewer 2 prose only | No admission before explicit patch; one tool-free call in the happy path, original caveat retained, peer output absent. |
| Wrong ref, unauthorized verdict change, invented rationale, dropped finding or unverified item | Reject the patch; no weakened assessment reaches readiness. |
| Insufficient evidence, tool access unavailable, oversized input or exhausted budget | Precise blocker, no silent truncation, no automatic full retry. |
| Two malformed patches, mixed size and reference errors | At most two calls total per response; no nested reset, including after restart. |
| Receipt mismatch, stale scope, changed candidate, expired run or unauthorized actor | Fail closed before admission; no replacement or grant. |
| Crash before launch, after receipt, after validation or after submission; simultaneous apply | Reconcile exactly once or block on ambiguity; no duplicate spend, vote or round. |
| Historical round-6 pair through readiness | Two admitted reviews, original failures intact, no new coder or full reviewer, unchanged round and submission, correct artifacts and counters. |
| Movers-style contradictory verdict | Only an explicit incomplete confirmation is admitted. Preserve all three unknowns and both peer receipts, including across a restart; a pass with findings has no repair offer. |
| Provider length, HTTP 429, and older exact-cap receipt | Preserve the original failure, distinguish confirmed and suspected causes, allow only the remaining call, and replay its saved receipt without a duplicate call. An unrelated transport failure gets no offer. |
| Ordinary review, substantive rejection and other roles | Existing policy, correction limits, validation and approval boundaries remain intact. |

Run the automatic and historical integration fixtures with:

```sh
cargo build
node --experimental-strip-types --input-type=module -e '
  import {runReasoningSmoke} from "./omp/tesselate.test.ts";
  for (const mode of ["response-recovery", "response-auto", "response-bound", "verdict-feedback", "verdict-unrepairable", "verdict-truncated", "verdict-legacy-cap", "verdict-rate-limited", "verdict-unknown-transport"]) {
    await runReasoningSmoke(process.cwd()+"/target/debug/tesselate",2,false,false,false,mode);
  }'
```
