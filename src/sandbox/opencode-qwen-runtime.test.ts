import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createOpenCodeQwenConfig,
  OPENCODE_QWEN_CLI_VERSION,
  OPENCODE_QWEN_MODEL_REFERENCE,
  OpenCodeQwenRuntimeError,
  parseOpenCodeQwenUsage,
  runOpenCodeQwenTask,
  type OpenCodeQwenSandbox,
} from "./opencode-qwen-runtime.js";

const environment = {
  VERCEL: "1",
  ED_OPENCODE_QWEN_ENABLED: "true",
  ED_OPEN_WEIGHT_MODEL_ENABLED: "true",
  ED_OPEN_WEIGHT_OPENROUTER_API_KEY: "dedicated-test-provider-key",
  ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED: "true",
};
const task = {
  repository: "acme/engineering-app",
  sourceCommit: "a".repeat(40),
  workspaceRevision: 4,
  files: [{ path: "README.md", content: "# Engineering App\n" }],
  prompt: "Inspect the project and improve the README with a concise architecture summary.",
};

function createHarness() {
  const commands: Array<{ cmd: string; args: string[]; cwd: string }> = [];
  const sandbox: OpenCodeQwenSandbox = {
    mkDir: vi.fn(async () => undefined),
    writeFiles: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    runCommand: vi.fn(async (options) => {
      commands.push(options);
      let stdout = "";
      if (options.args[1]?.includes("git init")) stdout = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n";
      if (options.cmd.endsWith("/.tools/opencode/node_modules/.bin/opencode")) stdout = [
        JSON.stringify({ type: "text", part: { text: "README updated" } }),
        JSON.stringify({ type: "step_finish", part: { tokens: { input: 1_000, output: 100, reasoning: 20, cache: { read: 50, write: 10 } } } }),
      ].join("\n");
      if (options.args[1]?.includes("git diff --name-only")) stdout = "README.md\n";
      if (options.args[1]?.includes("git diff --no-ext-diff")) stdout = "diff --git a/README.md b/README.md\n";
      return {
        exitCode: 0,
        stdout: async () => stdout,
        stderr: async () => "",
      };
    }),
    stop: vi.fn(async () => undefined),
  };
  const createSandbox = vi.fn(async () => sandbox);
  return { sandbox, createSandbox, commands };
}

describe("isolated OpenCode + Qwen runtime", () => {
  beforeEach(() => vi.clearAllMocks());

  it("aggregates completed OpenCode step usage and estimates spend conservatively", () => {
    const usage = parseOpenCodeQwenUsage([
      JSON.stringify({ type: "step_finish", part: { tokens: { input: 1_000, output: 100, reasoning: 20, cache: { read: 50, write: 10 } } } }),
      JSON.stringify({ type: "step_finish", part: { tokens: { input: 2_000, output: 200, reasoning: 30, cache: { read: 100, write: 20 } } } }),
    ].join("\n"));
    expect(usage).toMatchObject({
      inputTokens: 3_000,
      outputTokens: 300,
      reasoningTokens: 50,
      cachedInputTokens: 150,
      cacheWriteTokens: 30,
      steps: 2,
    });
    expect(usage.estimatedCostUsd).toBeGreaterThan(0);
  });

  it("rejects missing or malformed OpenCode usage events", () => {
    expect(() => parseOpenCodeQwenUsage('{"type":"text","part":{"text":"no usage"}}'))
      .toThrow(/no completed usage events/);
    expect(() => parseOpenCodeQwenUsage('{"type":"step_finish","part":{"tokens":{"input":"unknown","output":0}}}'))
      .toThrow(/incomplete token or cost usage/);
  });

  it("keeps the feature disabled until every explicit safety and spend gate is present", async () => {
    const harness = createHarness();
    for (const missing of [
      { ED_OPENCODE_QWEN_ENABLED: "false" },
      { ED_OPEN_WEIGHT_MODEL_ENABLED: "false" },
      { ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED: "false" },
      { VERCEL: "0" },
      { ED_OPEN_WEIGHT_OPENROUTER_API_KEY: "" },
    ]) {
      await expect(runOpenCodeQwenTask(task, {
        environment: { ...environment, ...missing },
        createSandbox: harness.createSandbox,
      })).rejects.toBeInstanceOf(OpenCodeQwenRuntimeError);
    }
    expect(harness.createSandbox).not.toHaveBeenCalled();
  });

  it("builds a pinned OpenCode config that permits only the Qwen provider", () => {
    const config = createOpenCodeQwenConfig() as {
      model: string;
      providers: Record<string, { models: Record<string, { modelID: string; limit: { context: number; output: number } }> }>;
      policies: Array<{ action: string; resource: string; effect: string }>;
    };
    expect(config.model).toBe(OPENCODE_QWEN_MODEL_REFERENCE);
    expect(config.providers["qwen-openrouter"]?.models["qwen3.5-35b-a3b"]).toMatchObject({
      modelID: "qwen/qwen3.5-35b-a3b",
      limit: { context: 32_000, output: 4_096 },
    });
    expect(config.policies).toContainEqual({
      action: "provider.use",
      resource: "*",
      effect: "deny",
    });
    expect(config.policies).toContainEqual({
      action: "provider.use",
      resource: "qwen-openrouter",
      effect: "allow",
    });
    expect(config.policies.some((rule) => rule.resource === "shell:git push *" && rule.effect === "deny")).toBe(true);
    expect(JSON.stringify(config)).not.toContain("OPENROUTER_API_KEY");
  });

  it("installs a pinned CLI, narrows egress to brokered OpenRouter, runs Qwen, collects a diff, and destroys the VM", async () => {
    const harness = createHarness();
    const result = await runOpenCodeQwenTask(task, {
      environment,
      createSandbox: harness.createSandbox,
    });

    expect(result).toMatchObject({
      engine: "opencode",
      provider: "openrouter",
      model: "qwen/qwen3.5-35b-a3b",
      cliVersion: OPENCODE_QWEN_CLI_VERSION,
      sourceCommit: task.sourceCommit,
      exitCode: 0,
      diff: "diff --git a/README.md b/README.md\n",
    });
    expect(harness.createSandbox).toHaveBeenCalledWith(expect.objectContaining({
      persistent: false,
      timeout: 600_000,
      resources: { vcpus: 1 },
      image: "vercel/sandbox/universal",
      networkPolicy: expect.objectContaining({
        allow: expect.objectContaining({
          "registry.npmjs.org": expect.any(Array),
        }),
      }),
    }));

    const written = (harness.sandbox.writeFiles as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Array<{ path: string; content: Buffer }>;
    expect(written.map((file) => file.path)).toContain("/vercel/sandbox/engineering-director/projects/acme/engineering-app/opencode.json");
    expect(written.map((file) => file.path)).toContain("/vercel/sandbox/engineering-director/projects/acme/engineering-app/README.md");
    expect(written.map((file) => file.content.toString("utf8")).join("\n")).not.toContain(environment.ED_OPEN_WEIGHT_OPENROUTER_API_KEY);

    const update = (harness.sandbox.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as {
      networkPolicy: { allow: Record<string, Array<{ transform?: Array<{ headers: Record<string, string> }> }>> };
    };
    expect(Object.keys(update.networkPolicy.allow)).toEqual(["openrouter.ai"]);
    expect(update.networkPolicy.allow["openrouter.ai"]?.[0]?.transform?.[0]?.headers.Authorization)
      .toBe(`Bearer ${environment.ED_OPEN_WEIGHT_OPENROUTER_API_KEY}`);
    expect(update.networkPolicy.allow["openrouter.ai"]?.[0]?.transform?.[0]?.headers.Host)
      .toBe("openrouter.ai");

    const install = harness.commands.find((command) => command.cmd === "npm");
    expect(install?.args).toContain("--prefix");
    expect(install?.args).toContain(`@opencode/cli@${OPENCODE_QWEN_CLI_VERSION}`);
    const execution = harness.commands.find((command) => command.cmd.endsWith("/.tools/opencode/node_modules/.bin/opencode"));
    expect(execution?.args).toEqual([
      "run", "--standalone", "--auto", "--format", "json", "--model", OPENCODE_QWEN_MODEL_REFERENCE,
      "--agent", "build", task.prompt,
    ]);
    expect(execution?.cwd).toBe("/vercel/sandbox/engineering-director/projects/acme/engineering-app");
    expect(harness.commands.find((command) => command.args[1]?.includes("git init"))?.cwd)
      .toBe("/vercel/sandbox/engineering-director/projects/acme/engineering-app");
    expect(harness.sandbox.stop).toHaveBeenCalledOnce();
  });

  it("rejects secret-bearing and policy-overriding workspace paths before creating a sandbox", async () => {
    const harness = createHarness();
    for (const path of [".env.production", "opencode.json", "opencode.jsonc", ".opencode/commands/task.md"]) {
      await expect(runOpenCodeQwenTask({
        ...task,
        files: [{ path, content: "untrusted configuration" }],
      }, {
        environment,
        createSandbox: harness.createSandbox,
      })).rejects.toThrow(/secret or generated path/);
    }
    expect(harness.createSandbox).not.toHaveBeenCalled();
  });

  it("cleans up the sandbox when OpenCode fails", async () => {
    const harness = createHarness();
    (harness.sandbox.runCommand as ReturnType<typeof vi.fn>).mockImplementation(async (options) => ({
      exitCode: options.cmd.endsWith("/.tools/opencode/node_modules/.bin/opencode") ? 1 : 0,
      stdout: async () => options.args[1]?.includes("git init") ? `${"a".repeat(40)}\n` : "",
      stderr: async () => options.cmd.endsWith("/.tools/opencode/node_modules/.bin/opencode") ? "model request failed" : "",
    }));
    await expect(runOpenCodeQwenTask(task, {
      environment,
      createSandbox: harness.createSandbox,
    })).rejects.toThrow(/OpenCode exited with status 1/);
    expect(harness.sandbox.stop).toHaveBeenCalledOnce();
  });

  it("refuses credential-bearing prompts before creating a sandbox", async () => {
    const harness = createHarness();
    await expect(runOpenCodeQwenTask({
      ...task,
      prompt: "Use this token: ghp_abcdefghijklmnopqrstuvwxyz1234567890",
    }, {
      environment,
      createSandbox: harness.createSandbox,
    })).rejects.toThrow(/prompt contains a high-confidence credential pattern/);
    expect(harness.createSandbox).not.toHaveBeenCalled();
  });

  it("does not allow the prompt to exceed the bounded request size", async () => {
    const harness = createHarness();
    await expect(runOpenCodeQwenTask({
      ...task,
      prompt: "x".repeat(32_001),
    }, {
      environment,
      createSandbox: harness.createSandbox,
    })).rejects.toThrow(/32 KB/);
    expect(harness.createSandbox).not.toHaveBeenCalled();
  });
});
