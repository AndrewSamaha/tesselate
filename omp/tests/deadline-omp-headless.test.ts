// Model-visible proof for the OMP delivery path: a real headless `omp` process
// talks to a loopback Chat Completions provider. No model, credentials or user
// configuration are used. The second provider request is inspected, not the
// extension's logs.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const extension = join(here, "..", "deadline-reminder.mjs");
const root = mkdtempSync(join(tmpdir(), "tesselate-deadline-omp-"));
const home = join(root, "home");
const workspace = join(root, "work");
const budgetPath = join(root, "attempt.budget.json");
const statePath = join(root, "attempt.reminders.json");
const note = "[Tesselate attempt clock]";
const installed = spawnSync("omp", ["--version"], { encoding: "utf8" });
if (installed.status !== 0) {
  console.log("SKIP OMP headless reminder: install omp to run the model-visible check");
  process.exit(0);
}
// The fixture owns its HOME; remove host profile overrides that would point
// OMP at real extension, model or credential directories.
function isolatedEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"), ...extra };
  for (const key of ["PI_CODING_AGENT_DIR", "PI_CONFIG_DIR", "OMP_PROFILE", "PI_PROFILE"]) delete env[key];
  return env;
}

function requestBodies() {
  const bodies: Array<{ messages?: Array<{ role?: string; content?: unknown }> }> = [];
  let calls = 0;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      if (request.method !== "POST" || !request.url?.startsWith("/v1/chat/completions")) {
        // Startup pokes other endpoints; the explicit models.yml is authoritative.
        response.writeHead(request.url === "/v1/models" ? 200 : 404, { "content-type": "application/json" });
        response.end(JSON.stringify(request.url === "/v1/models"
          ? { object: "list", data: [{ id: "model", object: "model", created: 0, owned_by: "fixture" }] }
          : {}));
        return;
      }
      bodies.push(JSON.parse(body));
      const index = calls++;
      response.writeHead(200, { "content-type": "text/event-stream", connection: "keep-alive" });
      const send = (delta: unknown, finish: string | null) => response.write(
        `data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 0,
          model: "fixture/model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      send({ role: "assistant", content: "" }, null);
      if (index === 0) {
        send({ tool_calls: [{ index: 0, id: "call_read_1", type: "function",
          function: { name: "read", arguments: JSON.stringify({ path: join(workspace, "note.txt"), i: "Reading fixture" }) } }] }, null);
        send({}, "tool_calls");
      } else {
        send({ content: "done" }, null);
        send({}, "stop");
      }
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  return { server, bodies, calls: () => calls, reset: () => { bodies.length = 0; calls = 0; } };
}

async function main() {
  mkdirSync(join(home, ".omp", "agent"), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "note.txt"), "fixture file contents\n");
  const loopback = requestBodies();
  await new Promise<void>(resolve => loopback.server.listen(0, "127.0.0.1", resolve));
  const port = (loopback.server.address() as AddressInfo).port;
  try {
    writeFileSync(join(home, ".omp", "agent", "models.yml"), `providers:
  fixture:
    baseUrl: http://127.0.0.1:${port}/v1
    api: openai-completions
    apiKey: fixture-key
    models:
      - id: model
        name: Fixture model
        reasoning: false
        input: [text]
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        contextWindow: 200000
        maxTokens: 4096
`);
    const now = Date.now();
    writeFileSync(budgetPath, JSON.stringify({
      version: 1, attempt_id: "attempt-omp-e2e", role: "reviewer",
      started_at: new Date(now - 95_000).toISOString(),
      deadline_at: new Date(now + 5_000).toISOString(),
      limit_seconds: 100, limit_kind: "role", limit_source: "max_review_seconds",
      role_limit_seconds: 100, role_limit_source: "max_review_seconds",
      remaining_seconds_at_dispatch: 5, immutable: true,
    }));
    // A synchronous spawn would block this process's loopback server too.
    const run = (withExtension: boolean, sessionDir: string) => new Promise<{ status: number | null; stdout: string; stderr: string }>(resolve => {
      const child = spawn("omp", [
        "-p", "--cwd", workspace, "--session-dir", sessionDir, "--no-extensions", "--no-skills",
        "--no-rules", "--no-context-files", "--no-lsp", "--no-pty", "--no-title",
        "--tools=read", "--model", "fixture/model",
        ...(withExtension ? ["-e", extension] : []),
        "Read note.txt and answer.",
      ], { stdio: ["ignore", "pipe", "pipe"], timeout: 60_000,
        env: isolatedEnv({ TESSELATE_ATTEMPT_BUDGET: budgetPath, TESSELATE_ATTEMPT_REMINDERS: statePath }) });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", chunk => { stdout += chunk; });
      child.stderr.on("data", chunk => { stderr += chunk; });
      child.on("close", status => resolve({ status, stdout, stderr }));
    });

    const control = await run(false, join(root, "session-control"));
    assert.equal(control.status, 0, `${control.stdout}\n${control.stderr}`);
    assert.equal(loopback.bodies.length, 2, "the control run made the expected two requests");
    const controlText = JSON.stringify(loopback.bodies[1]);
    assert.equal(controlText.includes(note), false, "without the extension the next request has no reminder");

    loopback.reset();
    rmSync(statePath, { force: true });
    const delivered = await run(true, join(root, "session-delivered"));
    assert.equal(delivered.status, 0, `${delivered.stdout}\n${delivered.stderr}`);
    assert.equal(loopback.bodies.length, 2, "the instrumented run made the expected two requests");
    const messages = loopback.bodies[1].messages ?? [];
    const carrying = messages.filter(message => JSON.stringify(message.content ?? "").includes(note));
    assert.equal(carrying.length, 1, "the next provider request carries exactly one reminder");
    assert.notEqual(carrying[0].role, "tool", "the reminder is outside the tool result");
    assert.match(JSON.stringify(carrying[0].content), /final|remaining/i);
    assert.match(JSON.stringify(messages.filter(message => message.role === "tool")), /fixture file contents/,
      "the tool result keeps only the file contents");
    assert.equal(readFileSync(statePath, "utf8").includes("attempt-omp-e2e"), true,
      "the delivered cadence is attempt-scoped state");
  } finally {
    await new Promise<void>(resolve => loopback.server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}

await main();
console.log("PASS OMP headless reminder: the next provider request carries one separate labeled note; control request does not");
