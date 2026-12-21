import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { isAbsolute } from "node:path";
import { promptId as identifyPrompt, AwaitingInput, attachDriver, extendPolicy, approvePublish, awaitRun, continueWorkflow, isRunId, publishRun, reconcileRun, repoFor,
  pruneRun, driverRepair, checkpointRecovery, specificationChange, reviseSupervisorQuestion, resolveSpecificationPreview, resolveSupervisor, resumeFeature, startFeature, steerRun, workflowRecord, workflowSettings, workflowStatus,
  salvageInventory, restoreRecordSalvage, validateIntakeFields, attentionForRun } from "./tesselate.ts";
import type { Config, Spec, UIOps } from "./tesselate.ts";
import { parseWorkflowGraph } from "./workflow.ts";
import { ROLE_PRESETS } from "./roles.ts";

const [action, configPath, stateDir, binary, requestPath, credentialFile] = process.argv.slice(2);
let launchState="returned";
let runId: string | undefined;
let repo: string | undefined;
const prompts: Array<{ id: string; kind: "text" | "select" | "confirm"; question: string; choices?: string[] }> = [];

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
  return value as Record<string, unknown>;
}
function string(value: unknown, field: string, optional = false): string | undefined {
  if (value === undefined && optional) return undefined;
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(`Expected nonempty ${field}.`);
  return value.trim();
}
function numberValue(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error(`Expected nonnegative integer ${field}.`);
  return value;
}
function print(value: unknown): void { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }

function launchObservation(status:string, error?:string) {
  const path=process.env.TESSELATE_LAUNCH_RECEIPT;
  if (!path) return;
  const receipt=object(JSON.parse(readFileSync(path,"utf8")));
  if (receipt.launch_id !== process.env.TESSELATE_LAUNCH_ID) throw new Error("Launch receipt identity mismatch");
  const temporary=`${path}.${process.pid}.tmp`;
  writeFileSync(temporary,JSON.stringify({...receipt,status,pid:process.pid,run_id:runId ?? receipt.run_id,updated_at:new Date().toISOString(),...(error?{error}: {})}),{mode:0o600,flag:"wx"});
  renameSync(temporary,path);
}
async function main(): Promise<void> {
  if (process.env.TESSELATE_WORKER === "1") throw new Error("Workers must not drive Tesselate runs.");
  const config = { ...object(JSON.parse(readFileSync(configPath, "utf8"))), state_dir: stateDir, binary,
    harness: "freehand", ...(credentialFile ? { supervisor_credential_file: credentialFile } : {}) } as Config;
  for (const path of [config.state_dir, config.binary, config.workspace_root, config.supervisor_credential_file]) {
    if (typeof path !== "string" || !isAbsolute(path)) throw new Error("Invalid installation configuration; reinstall Freehand integration.");
  }
  const raw = requestPath ? readFileSync(requestPath === "-" ? 0 : requestPath, "utf8") : "{}";
  const { answers: a, ...request } = object(JSON.parse(raw));
  const answers = a === undefined ? {} : object(a);
  repo = await repoFor(string(request.repo, "repo", true) ?? process.cwd(), config);
  const allowed = {
    start: ["goal", "acceptance_criteria", "constraints", "base_branch", "validation_command", "graph", "template", "model",
      "accept_provisioning", "publish_branch", "supervision", "independent_work", "predecessor_run_id"],
    repair:["run_id","reason","human_source","release_holds","supersede_checkpoints","retry_checkpoints","import_probes","retry_probes","supersede_attempts","response_recovery"],
    recover:["run_id","mode","checkpoint_id","assessment_seconds","preview_id","preview_hash"],
    question:["run_id","checkpoint_id","question","human_source"],
    amend:["alternative","batch","run_id","mode","specification","classification","preview_id","preview_hash"],
    adopt:["batch","run_id","mode","specification","classification","preview_id","preview_hash"],
    resolve: ["preview_id", "preview_hash", "approve", "run_id", "checkpoint_id", "spec_revision", "evidence_version", "choice", "human_source"],
    status: ["run_id"], salvage: ["run_id", "attempt_id", "paths"], templates: ["reference"], resume: ["run_id", "model", "retry", "reason", "human_source"],
    attach: ["run_id", "reason"], detach: ["run_id", "reason"],
    continue: ["run_id", "batch", "decision", "reason"],
    publish: ["run_id", "branch", "title", "body", "draft", "accept", "reason"],
    "approve-publish": ["run_id", "accept", "reason"],
    approve_publish: ["run_id", "accept", "reason"],
    await: ["run_id", "until", "timeout_seconds"],
    attention: ["run_id", "cursor", "timeout_seconds", "limit", "include_trace", "replay"],
    reconcile: ["run_id", "apply"],
    steer: ["run_id", "worker", "kind", "note"], prune: ["run_id"],
    extend: ["run_id","reason","grant_id","human_source","extend_run_hours","review_seconds","worker_seconds","retry_timed_out","attempts_per_label","review_quorum","task_id","repair","min_independent_reviewers","max_review_rounds","max_task_retries","max_concurrent_assignments"],
  }[action];
  if (!allowed || Object.keys(request).some(key => key !== "repo" && !allowed.includes(key))) throw new Error(`Unknown ${action} request field.`);
  const id = string(request.run_id, "run_id", true);
  if (id && !isRunId(id)) throw new Error("A full run UUID is required.");
  if (action === "status") { print(await workflowStatus(config, repo, id)); return; }
  if (action === "salvage") {
    if (!id) throw new Error("A full run ID is required.");
    runId = id;
    const record = workflowRecord(config, repo, id);
    if (request.attempt_id !== undefined) {
      if (request.paths !== undefined && !Array.isArray(request.paths)) throw new Error("paths must be an array.");
      const paths = request.paths === undefined ? undefined : request.paths.map(value => string(value, "paths")!);
      print(restoreRecordSalvage(record, { attempt_id: string(request.attempt_id, "attempt_id")!, paths }));
    } else print(salvageInventory(record));
    return;
  }
  if (action === "templates") {
    const reference = string(request.reference, "reference", true);
    print(workflowSettings(config, repo, reference));
    if (!reference) process.stderr.write(`Role presets: ${Object.keys(ROLE_PRESETS).join(", ")}\n`);
    return;
  }
  const model = string(request.model, "model", true);
  const ask = (kind: "text" | "select" | "confirm", question: string, choices?: string[]): string => {
    const scope = runId ? { runId } : { action, repo, request };
    const promptId = identifyPrompt(scope, kind, question, choices);
    const answer = Object.hasOwn(answers, promptId) ? string(answers[promptId], "answer") : undefined;
    if (answer === undefined) {
      if (!prompts.some(prompt => prompt.id === promptId)) prompts.push({ id: promptId, kind, question, choices });
      throw new AwaitingInput("Waiting for an answer from the person.");
    }
    if (choices && !choices.includes(answer)) throw new Error(`Answer must be one of: ${choices.join(", ")}`);
    return answer;
  };
  const ui: UIOps = {
    onRun(id) { runId = id; launchObservation("run-linked"); },
    async input(question) { return ask("text", question); },
    async select(question, choices) { return ask("select", question, choices); },
    async confirm(question) { return ask("confirm", question, ["yes", "no"]) === "yes"; },
    notify(message) { process.stderr.write(`${message}\n`); },
  };
  if (action === "start") {
    // Classify raw JSON before coercion so an array or number is reported as a
    // wrong type, not as a misleading "nonempty" string.
    validateIntakeFields({ ...request,
      validation_command: request.validation_command ?? workflowSettings(config, repo).validation_command ?? "" });
    const template = string(request.template, "template", true);
    if ((request.graph === undefined) === !template) throw new Error("Supply exactly one of graph or template.");
    const settings = workflowSettings(config, repo);
    let supervision: Spec["supervision"];
    if (request.supervision !== undefined) {
      const value = object(request.supervision);
      const allowed = ["enabled", "phase", "max_checkpoint_seconds", "max_review_seconds", "max_worker_seconds", "review_soft_seconds", "retrieval_limits"];
      if (value.enabled !== true || Object.keys(value).some(k => !allowed.includes(k)) || (value.phase !== undefined && !["planning", "implementation"].includes(String(value.phase)))) throw new Error("Invalid explicit supervision opt-in.");
      for (const k of allowed.slice(2).filter(k=>k!=="retrieval_limits")) if (value[k] !== undefined && (!Number.isInteger(value[k]) || Number(value[k]) < 1 || Number(value[k]) > 7200)) throw new Error(`Invalid finite ${k} budget.`);
      if(value.retrieval_limits!==undefined) {
        const limits=object(value.retrieval_limits);const ceilings={max_count:8,max_bytes:65536,max_seconds:30};
        if(Object.keys(limits).sort().join(",")!=="max_bytes,max_count,max_seconds" || Object.entries(ceilings).some(([k,max])=>!Number.isInteger(limits[k]) || Number(limits[k])<1 || Number(limits[k])>max))throw new Error("Invalid bounded retrieval limits");
      }
      supervision = value as Spec["supervision"];
    }
    const spec: Spec = {
      ...(supervision ? { supervision } : {}),
      ...(request.independent_work===true?{independent_work:true}:{}),
      ...(request.predecessor_run_id?{predecessor_run_id:string(request.predecessor_run_id,"predecessor_run_id")!}:{}),
      goal: string(request.goal, "goal")!, acceptance_criteria: string(request.acceptance_criteria, "acceptance_criteria")!,
      constraints: request.constraints === "" || request.constraints === undefined ? "" : string(request.constraints, "constraints")!,
      base_branch: string(request.base_branch, "base_branch")!,
      ...(request.accept_provisioning === true ? { accept_provisioning: true } : {}),
      ...(request.publish_branch ? { publish_branch: string(request.publish_branch, "publish_branch")! } : {}),
      validation_command: string(request.validation_command, "validation_command", true) ?? settings.validation_command ?? "",
    };
    const workflow = template ? workflowSettings(config, repo, template) : { graph: parseWorkflowGraph(request.graph) };
    if (!("graph" in workflow) || !workflow.graph) throw new Error("Template did not resolve to a workflow graph.");
    const record = await startFeature(config, repo, spec, ui, model, { graph: workflow.graph, source: "source" in workflow ? workflow.source : undefined });
    runId = record.run_id;
  } else if(action==="repair") {
    if (!id) throw new Error("Supply run_id for Driver repair.");
    runId=id;print(await driverRepair(config,workflowRecord(config,repo,id),request as never));return;
  } else if(action==="recover") {
    if (!id || !["preview","apply"].includes(String(request.mode))) throw new Error("Supply run_id and mode preview/apply.");
    runId=id;print(await checkpointRecovery(config,workflowRecord(config,repo,id),request as never));return;
  } else if(action==="question") {
    if(!id)throw new Error("A full run ID is required");runId=id;
    await reviseSupervisorQuestion(config,workflowRecord(config,repo,id),{checkpoint_id:string(request.checkpoint_id,"checkpoint_id")!,question:object(request.question),human_source:string(request.human_source,"human_source")!});
  } else if (action === "amend" || action === "adopt") {
    if (!id || !["preview","apply"].includes(String(request.mode))) throw new Error("Supply run_id and mode preview/apply.");
    runId = id;
    print(await specificationChange(config, workflowRecord(config, repo, id), request as never, action === "adopt")); return;
  } else if (action === "resolve" && request.preview_id) {
    if (!id || typeof request.approve !== "boolean") throw new Error("Exact preview response requires run_id and boolean approve.");
    runId = id;
    await resolveSpecificationPreview(config, workflowRecord(config, repo, id), {preview_id:string(request.preview_id,"preview_id")!, preview_hash:string(request.preview_hash,"preview_hash")!,approve:request.approve,human_source:string(request.human_source,"human_source")!});
  } else if (action === "resolve") {
    if (!id || !Number.isInteger(request.spec_revision)) throw new Error("A full run ID and exact specification revision are required.");
    runId = id;
    await resolveSupervisor(config, workflowRecord(config, repo, id), {
      checkpoint_id: string(request.checkpoint_id, "checkpoint_id")!, spec_revision: Number(request.spec_revision),
      evidence_version: string(request.evidence_version, "evidence_version")!, choice: string(request.choice, "choice")!, human_source: string(request.human_source, "human_source")!,
    });
  } else if (action === "resume") {
    if (id) runId = id;
    const record = await resumeFeature(config, repo, ui, id, model, request.retry === true, string(request.reason, "reason", true), string(request.human_source, "human_source", true));
    runId = record.run_id;
  } else if (action === "attach" || action === "detach") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    await attachDriver(config, workflowRecord(config, repo, id), string(request.reason, "reason")!, action === "attach");
  } else if (action === "extend") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    print(await extendPolicy(config, workflowRecord(config, repo, id), {
      reason:string(request.reason, "reason")!, grant_id:string(request.grant_id, "grant_id", true),
      human_source:string(request.human_source, "human_source", true), extend_run_hours:numberValue(request.extend_run_hours, "extend_run_hours"),
      review_seconds:numberValue(request.review_seconds, "review_seconds"), worker_seconds:numberValue(request.worker_seconds, "worker_seconds"),
      retry_timed_out:Array.isArray(request.retry_timed_out) ? request.retry_timed_out.map(value=>string(value,"retry_timed_out")!) : undefined,
      attempts_per_label:numberValue(request.attempts_per_label, "attempts_per_label"), review_quorum:numberValue(request.review_quorum, "review_quorum"),
      task_id:string(request.task_id,"task_id",true),
      repair:request.repair === undefined ? undefined : {authorize:object(request.repair).authorize === true},
    }));
    return;
  } else if (action === "publish") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    await publishRun(config, repo, id, {
      branch: string(request.branch, "branch", true), title: string(request.title, "title", true),
      body: string(request.body, "body", true), draft: request.draft !== false, accept: request.accept === true, reason: string(request.reason, "reason", true),
    });
  } else if (action === "approve-publish" || action === "approve_publish") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    await approvePublish(config, repo, id, request.accept === true, string(request.reason, "reason", true));
  } else if (action === "await") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    const until = Array.isArray(request.until) ? request.until.map(value => string(value, "until")!) : undefined;
    const timeout = typeof request.timeout_seconds === "number" ? request.timeout_seconds : 600;
    print(await awaitRun(config, repo, id, until as never, timeout));
    return;
  } else if (action === "attention") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on("SIGINT", cancel);
    process.on("SIGTERM", cancel);
    try {
      const result = await attentionForRun(config, repo, id, {
        cursor: string(request.cursor, "cursor", true),
        timeoutSeconds: numberValue(request.timeout_seconds, "timeout_seconds"),
        limit: numberValue(request.limit, "limit"),
        includeTrace: request.include_trace === true,
        replay: request.replay === true,
      }, controller.signal);
      print(result);
      if (result.cancelled) process.exitCode = 130;
    } finally {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
    }
    return;
  } else if (action === "reconcile") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    print(await reconcileRun(config, repo, id, request.apply === true));
    return;
  } else if (action === "prune") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    print(pruneRun(config, repo, id));
  } else if (action === "steer") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    print(await steerRun(config, repo, id, string(request.worker, "worker")!, string(request.kind, "kind")!, string(request.note, "note", true)));
  } else if (action === "continue") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    await continueWorkflow(config, workflowRecord(config, repo, id), ui,
      { batch: request.batch, decision: string(request.decision, "decision", true), reason: string(request.reason, "reason", true) });
  }
  const status=await workflowStatus(config, repo, runId);
  launchState="state" in status?String(status.state):"returned";
  print(status);
}

try { await main(); launchObservation(launchState); }
catch (error) {
  launchObservation(error instanceof AwaitingInput ? "waiting" : "failed", error instanceof Error ? error.message.replace(/\b(credential|token|secret)=[^\s]+/gi,"$1=[redacted]").slice(0,1200) : "Launch failed");
  if (error instanceof AwaitingInput && !prompts.length) print({ status: "needs-approval", repo, run_id: runId, message: error.message });
  else if (error instanceof AwaitingInput && prompts.length) print({ status: "awaiting_input", repo, run_id: runId, prompts });
  else {
    print({ status: "error", repo, run_id: runId, error: (error instanceof Error ? error.message : String(error))
      .replace(/\b(credential|token|secret)=[^\s]+/gi, "$1=[redacted]").slice(0, 2400) });
    process.exitCode = 2;
  }
}
