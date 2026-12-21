// Model-visible proof for the Freehand delivery path: the stock `freehand -p`
// process runs a scripted Chat Completions provider in this process. The first
// response asks for one real bash command; the second provider request is
// inspected for the labeled note. The note must be outside the tool output.
//
// Freehand is an external harness, so this check is opt-in on a machine with
// `freehand` installed: TESSELATE_FREEHAND_TEST=1 bun omp/tests/deadline-freehand-headless.test.ts
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareAttemptReminders } from "../tesselate.ts";

const here = dirname(fileURLToPath(import.meta.url));
const freehand = spawnSync("freehand", ["--version"], { encoding: "utf8" });
if (freehand.status !== 0 || !/^freehand 0\.1\.4/m.test(freehand.stdout) || process.env.TESSELATE_FREEHAND_TEST !== "1") {
  console.log("SKIP Freehand headless reminder: needs Freehand 0.1.4 and TESSELATE_FREEHAND_TEST=1");
  process.exit(0);
}

const root = mkdtempSync(join(tmpdir(), "tesselate-deadline-freehand-"));
const home = join(root, "home");
const workspace = join(root, "work");
const runDir = join(root, "run");
const note = "[Tesselate attempt clock]";
mkdirSync(home, { recursive: true });
mkdirSync(workspace, { recursive: true });
mkdirSync(runDir, { recursive: true });
const log = join(runDir, "worker-reviewer.log");
const budgetPath = `${log}.budget.json`;
const now = Date.now();
writeFileSync(budgetPath, JSON.stringify({
  version: 1, attempt_id: "attempt-freehand-e2e", role: "reviewer",
  started_at: new Date(now - 95_000).toISOString(),
  deadline_at: new Date(now + 5_000).toISOString(),
  limit_seconds: 100, limit_kind: "role", limit_source: "max_review_seconds",
  role_limit_seconds: 100, role_limit_source: "max_review_seconds",
  remaining_seconds_at_dispatch: 5, immutable: true,
}));
const setup = prepareAttemptReminders({ harness: "freehand" }, {
  log, attempt: { id: "attempt-freehand-e2e", budget: JSON.parse(readFileSync(budgetPath, "utf8")), budget_path: budgetPath },
})!;
assert.equal(setup.available, true);

let calls = 0;
const requests: Array<{ messages: Array<{ role: string; content?: unknown }> }> = [];
const server = createServer((request, response) => {
  let body = "";
  request.on("data", chunk => { body += chunk; });
  request.on("end", () => {
    if (request.method !== "POST" || !request.url?.startsWith("/chat/completions")) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end("{}");
      return;
    }
    const parsed = JSON.parse(body) as { messages: Array<{ role: string; content?: unknown }> };
    requests.push(parsed);
    const index = calls++;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: unknown, finish: string | null) => response.write(
      `data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 0,
        model: "fixture-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    send({ role: "assistant", content: "" }, null);
    if (index === 0) {
      send({ tool_calls: [{ index: 0, id: "call_bash_1", type: "function",
        function: { name: "bash", arguments: JSON.stringify({ command: "printf 'command output\\n'" }) } }] }, null);
      send({}, "tool_calls");
    } else {
      send({ content: "Final review result." }, null);
      send({}, "stop");
    }
    response.write("data: [DONE]\n\n");
    response.end();
  });
});

try {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, FREEHAND_HOME: home,
    FIXTURE_KEY: "fixture-key", ...setup.env };
  for (const key of ["FREEHAND_SESSION", "PI_CODING_AGENT_DIR", "PI_CONFIG_DIR", "OMP_PROFILE", "PI_PROFILE"]) delete env[key];
  const child = spawn("freehand", [
    "--json", "-p", "-", "--provider", "openai-chat", "--api-base", `http://127.0.0.1:${port}`,
    "--api-key-env", "FIXTURE_KEY", "--model", "fixture-model",
  ], { cwd: workspace, stdio: ["pipe", "pipe", "pipe"], env });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.end("Run one command and return a final review result.\n");
  const status = await new Promise<number | null>(resolve => child.on("close", resolve));
  assert.equal(status, 0, `${stdout}\n${stderr}`);
  assert.equal(requests.length, 2, "the scripted run made the expected two provider requests");
  const messages = requests[1].messages;
  const carrying = messages.filter(message => JSON.stringify(message.content ?? "").includes(note));
  assert.equal(carrying.length, 1, "the next provider request carries exactly one reminder");
  // Freehand's stock model-visible boundary is the bash tool result: the note
  // is appended after the command finishes, never inside its pipeline or files.
  assert.equal(carrying[0].role, "tool");
  const toolText = String(carrying[0].content ?? "");
  assert.match(toolText, /command output/, "the command output reaches the model");
  assert.ok(toolText.indexOf(note) > toolText.indexOf("command output"), "the note follows the completed command");
  assert.match(toolText.slice(toolText.indexOf(note)), /final report/i);
  const events = stdout.trimEnd().split("\n").map(line => JSON.parse(line) as { type: string; summary?: string });
  const final = events.filter(event => event.type === "result");
  assert.equal(final.length, 1);
  assert.equal((final[0].summary ?? "").includes(note), false, "the note never enters the final JSONL result");
  assert.equal(events.filter(event => event.type === "tool_end" && JSON.stringify(event).includes(note)).length, 1,
    "the note travels only with the completed bash tool result");
  assert.equal(JSON.parse(readFileSync(`${log}.reminders.json`, "utf8")).attempt_id, "attempt-freehand-e2e");
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
}

console.log("PASS Freehand headless reminder: stock freehand 0.1.4 delivers one separate labeled note to the next provider request");
