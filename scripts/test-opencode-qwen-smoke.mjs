import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

function runProcess(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let overflowed = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);
    const collect = (stream, target) => {
      stream.on("data", (chunk) => {
        if (target === "stdout") stdout += chunk.toString("utf8");
        else stderr += chunk.toString("utf8");
        if (Buffer.byteLength(stdout, "utf8") + Buffer.byteLength(stderr, "utf8") > options.maxBufferBytes) {
          overflowed = true;
          child.kill("SIGKILL");
        }
      });
    };
    collect(child.stdout, "stdout");
    collect(child.stderr, "stderr");
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (status, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`${command} exceeded its ${options.timeoutMs} ms timeout.`));
      } else if (overflowed) {
        reject(new Error(`${command} exceeded its ${options.maxBufferBytes} byte output limit.`));
      } else {
        resolve({ status, signal, stdout, stderr });
      }
    });
  });
}

const root = await mkdtemp(join(tmpdir(), "engineering-director-opencode-"));
const workspace = join(root, "workspace");
const home = join(root, "home");
let receivedCompletion = false;

const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url?.endsWith("/models")) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      object: "list",
      data: [{ id: "qwen/qwen3.5-35b-a3b", object: "model", created: 1, owned_by: "smoke-test" }],
    }));
    return;
  }
  if (request.method !== "POST" || !request.url?.endsWith("/chat/completions")) {
    response.writeHead(404);
    response.end();
    return;
  }

  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  if (body.model !== "qwen/qwen3.5-35b-a3b") {
    response.writeHead(400, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "Unexpected model ID." } }));
    return;
  }
  receivedCompletion = true;
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const chunks = [
    {
      id: "chatcmpl-ed-smoke",
      object: "chat.completion.chunk",
      created: 1,
      model: body.model,
      choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
    },
    {
      id: "chatcmpl-ed-smoke",
      object: "chat.completion.chunk",
      created: 1,
      model: body.model,
      choices: [{ index: 0, delta: { content: "SMOKE_OK" }, finish_reason: null }],
    },
    {
      id: "chatcmpl-ed-smoke",
      object: "chat.completion.chunk",
      created: 1,
      model: body.model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    },
  ];
  for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\\n\\n`);
  response.end("data: [DONE]\\n\\n");
});

try {
  await mkdir(workspace, { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(join(workspace, "README.md"), "# OpenCode smoke workspace\\n");
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The local mock provider did not bind a TCP port.");
  const baseURL = `http://127.0.0.1:${address.port}/v1`;
  const config = {
    $schema: "https://opencode.ai/config.json",
    model: "qwen-openrouter/qwen3.5-35b-a3b",
    default_agent: "build",
    update: "disable",
    providers: {
      "qwen-openrouter": {
        name: "Qwen OpenAI-compatible smoke provider",
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL },
        models: {
          "qwen3.5-35b-a3b": {
            name: "Qwen smoke model",
            modelID: "qwen/qwen3.5-35b-a3b",
            limit: { context: 32_000, output: 4_096 },
            cost: { input: 0.24, output: 1.8, cache: { read: 0.15, write: 0.24 } },
          },
        },
      },
    },
    agents: { build: { steps: 1 } },
    policies: [
      { action: "provider.use", resource: "*", effect: "deny" },
      { action: "provider.use", resource: "qwen-openrouter", effect: "allow" },
      { action: "tool.use", resource: "*", effect: "deny" },
    ],
  };
  await writeFile(join(workspace, "opencode.json"), JSON.stringify(config, null, 2));

  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    TMPDIR: process.env.RUNNER_TEMP ?? tmpdir(),
    NO_COLOR: "1",
    CI: "1",
  };
  const version = await runProcess("opencode", ["--version"], {
    cwd: workspace,
    env,
    timeoutMs: 30_000,
    maxBufferBytes: 64 * 1024,
  });
  if (version.status !== 0 || !version.stdout.includes("2.6.7")) {
    throw new Error(`Unexpected OpenCode CLI version: ${version.stdout}\\n${version.stderr}`);
  }

  const run = await runProcess("opencode", [
    "run",
    "--standalone",
    "--auto",
    "--format",
    "json",
    "--model",
    "qwen-openrouter/qwen3.5-35b-a3b",
    "--agent",
    "build",
    "Reply exactly with SMOKE_OK. Do not call tools.",
  ], {
    cwd: workspace,
    env,
    timeoutMs: 90_000,
    maxBufferBytes: 2 * 1024 * 1024,
  });

  if (run.status !== 0) {
    throw new Error(`OpenCode run failed (status ${run.status}).\\nstdout:\\n${run.stdout}\\nstderr:\\n${run.stderr}`);
  }
  if (!receivedCompletion || !run.stdout.includes("SMOKE_OK")) {
    throw new Error(`OpenCode did not complete a request against the mock Qwen endpoint.\\nstdout:\\n${run.stdout}\\nstderr:\\n${run.stderr}`);
  }
  process.stdout.write("OpenCode 2.6.7 completed a non-billable OpenAI-compatible Qwen smoke task.\\n");
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
