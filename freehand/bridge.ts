import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { AwaitingInput, continueWorkflow, isRunId, repoFor, resumeFeature, startFeature,
  workflowRecord, workflowSettings, workflowStatus } from "./tesselate.ts";
import type { Config, Spec, UIOps } from "./tesselate.ts";
import { parseWorkflowGraph } from "./workflow.ts";

const [action, configPath, stateDir, binary, requestPath, credentialFile] = process.argv.slice(2);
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
function print(value: unknown): void { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }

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
    start: ["goal", "acceptance_criteria", "constraints", "base_branch", "validation_command", "graph", "template", "model"],
    status: ["run_id"], templates: ["reference"], resume: ["run_id", "model"], continue: ["run_id", "batch", "decision", "reason"],
  }[action];
  if (!allowed || Object.keys(request).some(key => key !== "repo" && !allowed.includes(key))) throw new Error(`Unknown ${action} request field.`);
  const id = string(request.run_id, "run_id", true);
  if (id && !isRunId(id)) throw new Error("A full run UUID is required.");
  if (action === "status") { print(workflowStatus(config, repo, id)); return; }
  if (action === "templates") { print(workflowSettings(config, repo, string(request.reference, "reference", true))); return; }
  const model = string(request.model, "model", true);
  const ask = (kind: "text" | "select" | "confirm", question: string, choices?: string[]): string => {
    const scope = runId ? { runId } : { action, repo, request };
    const promptId = createHash("sha256").update(JSON.stringify({ scope, kind, question, choices })).digest("hex");
    const answer = Object.hasOwn(answers, promptId) ? string(answers[promptId], "answer") : undefined;
    if (answer === undefined) {
      if (!prompts.some(prompt => prompt.id === promptId)) prompts.push({ id: promptId, kind, question, choices });
      throw new AwaitingInput("Waiting for an answer from the person.");
    }
    if (choices && !choices.includes(answer)) throw new Error(`Answer must be one of: ${choices.join(", ")}`);
    return answer;
  };
  const ui: UIOps = {
    onRun(id) { runId = id; },
    async input(question) { return ask("text", question); },
    async select(question, choices) { return ask("select", question, choices); },
    async confirm(question) { return ask("confirm", question, ["yes", "no"]) === "yes"; },
    notify(message) { process.stderr.write(`${message}\n`); },
  };
  if (action === "start") {
    const template = string(request.template, "template", true);
    if ((request.graph === undefined) === !template) throw new Error("Supply exactly one of graph or template.");
    const settings = workflowSettings(config, repo);
    const spec: Spec = {
      goal: string(request.goal, "goal")!, acceptance_criteria: string(request.acceptance_criteria, "acceptance_criteria")!,
      constraints: request.constraints === "" || request.constraints === undefined ? "" : string(request.constraints, "constraints")!,
      base_branch: string(request.base_branch, "base_branch")!,
      validation_command: string(request.validation_command, "validation_command", true) ?? settings.validation_command ?? "",
    };
    const workflow = template ? workflowSettings(config, repo, template) : { graph: parseWorkflowGraph(request.graph) };
    if (!("graph" in workflow) || !workflow.graph) throw new Error("Template did not resolve to a workflow graph.");
    const record = await startFeature(config, repo, spec, ui, model, { graph: workflow.graph, source: "source" in workflow ? workflow.source : undefined });
    runId = record.run_id;
  } else if (action === "resume") {
    if (id) runId = id;
    const record = await resumeFeature(config, repo, ui, id, model);
    runId = record.run_id;
  } else if (action === "continue") {
    if (!id) throw new Error("A full run UUID is required.");
    runId = id;
    await continueWorkflow(config, workflowRecord(config, repo, id), ui,
      { batch: request.batch, decision: string(request.decision, "decision", true), reason: string(request.reason, "reason", true) });
  }
  print(workflowStatus(config, repo, runId));
}

try { await main(); }
catch (error) {
  if (error instanceof AwaitingInput && prompts.length) print({ status: "awaiting_input", repo, run_id: runId, prompts });
  else {
    print({ status: "error", repo, run_id: runId, error: (error instanceof Error ? error.message : String(error))
      .replace(/\b(credential|token|secret)=[^\s]+/gi, "$1=[redacted]").slice(0, 2400) });
    process.exitCode = 2;
  }
}
