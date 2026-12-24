import { Sandbox } from "@vercel/sandbox";
import {
  createWorkspaceSnapshotArchive,
  type SnapshotFileInput,
} from "./workspace-snapshot-archive.js";
import { workspaceFilePath } from "./workspace-path.js";
import { containsHighConfidenceSecret, isSensitiveWorkspacePath } from "./isolated-node-tests.js";
import { OPEN_WEIGHT_AGENT_MODEL_ID } from "../ai/open-weight-model-provider.js";

export const OPENCODE_QWEN_CLI_VERSION = "2.6.7";
export const OPENCODE_QWEN_PROVIDER_ID = "qwen-openrouter";
export const OPENCODE_QWEN_MODEL_ID = "qwen3.5-35b-a3b";
export const OPENCODE_QWEN_MODEL_REFERENCE = `${OPENCODE_QWEN_PROVIDER_ID}/${OPENCODE_QWEN_MODEL_ID}`;
export const OPENCODE_QWEN_TASK_BUDGET_TARGET_USD = 1;
export const OPENCODE_QWEN_TIMEOUT_MS = 10 * 60 * 1000;
export const OPENCODE_QWEN_MODEL_RUN_TIMEOUT_MS = 5 * 60 * 1000;
export const OPENCODE_QWEN_MAX_PROMPT_BYTES = 32_000;
export const OPENCODE_QWEN_MAX_OUTPUT_BYTES = 256_000;
export const OPENCODE_QWEN_MAX_DIFF_BYTES = 220_000;

type NetworkPolicy = {
  allow: Record<string, Array<{
    transform?: Array<{ headers: Record<string, string> }>;
  }>>;
};

export interface OpenCodeQwenEnvironment {
  VERCEL?: string;
  ED_OPENCODE_QWEN_ENABLED?: string;
  ED_OPEN_WEIGHT_MODEL_ENABLED?: string;
  ED_OPEN_WEIGHT_OPENROUTER_API_KEY?: string;
  /** Set only after a hard provider-side spend limit has been configured and verified. */
  ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED?: string;
}

export interface OpenCodeQwenTaskInput {
  repository: string;
  sourceCommit: string;
  workspaceRevision: number;
  files: SnapshotFileInput[];
  prompt: string;
  signal?: AbortSignal;
}

export interface OpenCodeQwenUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  estimatedCostUsd: number;
  steps: number;
}

export interface OpenCodeQwenTaskResult {
  engine: "opencode";
  provider: "openrouter";
  model: typeof OPEN_WEIGHT_AGENT_MODEL_ID;
  cliVersion: typeof OPENCODE_QWEN_CLI_VERSION;
  sourceCommit: string;
  exitCode: number;
  output: string;
  stderr: string;
  usage: OpenCodeQwenUsage;
  diff: string;
  durationLimitMs: number;
  applicationBudgetTargetUsd: number;
}

export interface OpenCodeQwenCommandResult {
  exitCode: number;
  stdout(): Promise<string>;
  stderr(): Promise<string>;
}

export interface OpenCodeQwenSandbox {
  mkDir(path: string): Promise<void>;
  writeFiles(files: Array<{ path: string; content: Buffer }>): Promise<void>;
  update(options: { networkPolicy: NetworkPolicy }): Promise<unknown>;
  runCommand(options: {
    cmd: string;
    args: string[];
    cwd: string;
  }): Promise<OpenCodeQwenCommandResult>;
  stop(): Promise<unknown>;
}

export interface OpenCodeQwenDependencies {
  environment?: OpenCodeQwenEnvironment;
  createSandbox?: (options: {
    persistent: false;
    timeout: number;
    resources: { vcpus: 1 };
    image: "vercel/sandbox/universal";
    networkPolicy: NetworkPolicy;
  }) => Promise<OpenCodeQwenSandbox>;
}

export class OpenCodeQwenRuntimeError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OpenCodeQwenRuntimeError";
  }
}

const BOOTSTRAP_NETWORK_POLICY: NetworkPolicy = {
  allow: {
    "registry.npmjs.org": [{}],
    "github.com": [{}],
    "objects.githubusercontent.com": [{}],
    "release-assets.githubusercontent.com": [{}],
  },
};

function modelNetworkPolicy(apiKey: string): NetworkPolicy {
  return {
    allow: {
      "openrouter.ai": [{
        transform: [{
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Host: "openrouter.ai",
          },
        }],
      }],
    },
  };
}

export function createOpenCodeQwenConfig(): Record<string, unknown> {
  return {
    $schema: "https://opencode.ai/config.json",
    model: OPENCODE_QWEN_MODEL_REFERENCE,
    default_agent: "build",
    update: "disable",
    providers: {
      [OPENCODE_QWEN_PROVIDER_ID]: {
        name: "Qwen via OpenRouter",
        package: "@opencode/ai/providers/openai-compatible",
        settings: {
          baseURL: "https://openrouter.ai/api/v1",
          headerTimeout: 120_000,
          chunkTimeout: 120_000,
          timeout: 240_000,
        },
        models: {
          [OPENCODE_QWEN_MODEL_ID]: {
            name: "Qwen 3.5 35B A3B",
            modelID: OPEN_WEIGHT_AGENT_MODEL_ID,
            capabilities: { tools: true, input: ["text"], output: ["text"] },
            limit: {
              context: 32_000,
              output: 4_096,
            },
            // Conservative ceiling across the providers currently listed by OpenRouter.
            // The provider-side spend cap remains the actual hard limit.
            cost: {
              input: 0.24,
              output: 1.8,
              cache: { read: 0.15, write: 0.24 },
            },
          },
        },
      },
    },
    agents: {
      build: {
        steps: 8,
      },
    },
    permissions: [
      { action: "read", resource: "*.env*", effect: "deny" },
      { action: "edit", resource: "*.env*", effect: "deny" },
      { action: "external_directory", resource: "*", effect: "deny" },
    ],
    policies: [
      { action: "provider.use", resource: "*", effect: "deny" },
      { action: "provider.use", resource: OPENCODE_QWEN_PROVIDER_ID, effect: "allow" },
      { action: "tool.use", resource: "shell:git push *", effect: "deny" },
      { action: "tool.use", resource: "shell:git commit *", effect: "deny" },
      { action: "tool.use", resource: "shell:git remote *", effect: "deny" },
      { action: "tool.use", resource: "shell:git config *", effect: "deny" },
      { action: "tool.use", resource: "shell:git reset *", effect: "deny" },
      { action: "tool.use", resource: "shell:git clean *", effect: "deny" },
      { action: "tool.use", resource: "edit:opencode.json", effect: "deny" },
      { action: "tool.use", resource: "webfetch:*", effect: "deny" },
      { action: "tool.use", resource: "websearch:*", effect: "deny" },
      { action: "tool.use", resource: "external_directory:*", effect: "deny" },
    ],
  };
}

function getEnvironment(
  override?: OpenCodeQwenEnvironment,
): OpenCodeQwenEnvironment {
  return override ?? {
    VERCEL: process.env.VERCEL,
    ED_OPENCODE_QWEN_ENABLED: process.env.ED_OPENCODE_QWEN_ENABLED,
    ED_OPEN_WEIGHT_MODEL_ENABLED: process.env.ED_OPEN_WEIGHT_MODEL_ENABLED,
    ED_OPEN_WEIGHT_OPENROUTER_API_KEY: process.env.ED_OPEN_WEIGHT_OPENROUTER_API_KEY,
    ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED:
      process.env.ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED,
  };
}

function isUnsafeWorkspacePath(path: string): boolean {
  if (isSensitiveWorkspacePath(path)) return true;
  const segments = path.split("/").map((part) => part.toLowerCase());
  return segments.some((part) =>
    part === ".git" ||
    part === ".ssh" ||
    part === "node_modules" ||
    part === ".opencode" ||
    part === "opencode.json" ||
    part === "opencode.jsonc" ||
    part === ".env" ||
    (part.startsWith(".env.") && ![".env.example", ".env.sample", ".env.template"].includes(part)) ||
    part === "id_rsa" ||
    part === "id_ed25519" ||
    /\.(pem|key|p12|pfx|jks)$/i.test(part)
  );
}

function validateTask(input: OpenCodeQwenTaskInput): void {
  if (
    typeof input.prompt !== "string" ||
    input.prompt.trim().length === 0 ||
    Buffer.byteLength(input.prompt, "utf8") > OPENCODE_QWEN_MAX_PROMPT_BYTES
  ) {
    throw new OpenCodeQwenRuntimeError("The OpenCode task prompt is empty or exceeds the 32 KB limit.");
  }
  if (containsHighConfidenceSecret(input.prompt)) {
    throw new OpenCodeQwenRuntimeError("The task prompt contains a high-confidence credential pattern and cannot be sent to the coding runtime.");
  }
  if (
    !Array.isArray(input.files) ||
    input.files.length < 1 ||
    input.files.length > 400
  ) {
    throw new OpenCodeQwenRuntimeError("The OpenCode workspace file count is outside the permitted range.");
  }

  for (const file of input.files) {
    const normalized = workspaceFilePath(input.repository, file.path);
    if (isUnsafeWorkspacePath(normalized.path)) {
      throw new OpenCodeQwenRuntimeError("The workspace contains a secret or generated path that cannot be sent to the coding runtime.");
    }
    if (containsHighConfidenceSecret(file.content)) {
      throw new OpenCodeQwenRuntimeError("The workspace contains a high-confidence credential pattern that cannot be sent to the coding runtime.");
    }
  }

  // Reuse the repository's canonical snapshot validator for path, file-size,
  // total-size, baseline, and immutable-commit checks.
  createWorkspaceSnapshotArchive({
    repository: input.repository,
    sourceCommit: input.sourceCommit,
    workspaceRevision: input.workspaceRevision,
    files: input.files,
  });
}

export function parseOpenCodeQwenUsage(output: string): OpenCodeQwenUsage {
  const usage: OpenCodeQwenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    estimatedCostUsd: 0,
    steps: 0,
  };
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      throw new OpenCodeQwenRuntimeError("OpenCode emitted an invalid JSONL event; usage cannot be verified.");
    }
    if (typeof event !== "object" || event === null || !("type" in event) || event.type !== "step_finish") {
      continue;
    }
    const part = "part" in event && typeof event.part === "object" && event.part !== null
      ? event.part as Record<string, unknown>
      : undefined;
    const tokens = part?.tokens && typeof part.tokens === "object"
      ? part.tokens as Record<string, unknown>
      : undefined;
    const cache = tokens?.cache && typeof tokens.cache === "object"
      ? tokens.cache as Record<string, unknown>
      : {};
    const values = {
      input: tokens?.input,
      output: tokens?.output,
      reasoning: tokens?.reasoning ?? 0,
      cacheRead: cache.read ?? 0,
      cacheWrite: cache.write ?? 0,
    };
    if (
      !Number.isSafeInteger(values.input) || (values.input as number) < 0 ||
      !Number.isSafeInteger(values.output) || (values.output as number) < 0 ||
      !Number.isSafeInteger(values.reasoning) || (values.reasoning as number) < 0 ||
      !Number.isSafeInteger(values.cacheRead) || (values.cacheRead as number) < 0 ||
      !Number.isSafeInteger(values.cacheWrite) || (values.cacheWrite as number) < 0
    ) {
      throw new OpenCodeQwenRuntimeError("OpenCode returned incomplete token or cost usage; refusing to mark the task complete.");
    }
    usage.inputTokens += values.input as number;
    usage.outputTokens += values.output as number;
    usage.reasoningTokens += values.reasoning as number;
    usage.cachedInputTokens += values.cacheRead as number;
    usage.cacheWriteTokens += values.cacheWrite as number;
    usage.estimatedCostUsd +=
      ((values.input as number) * 0.24 + (values.cacheRead as number) * 0.15 +
        (values.cacheWrite as number) * 0.24 + (values.output as number) * 1.8) / 1_000_000;
    usage.steps += 1;
  }
  if (usage.steps < 1) {
    throw new OpenCodeQwenRuntimeError("OpenCode returned no completed usage events; task cost cannot be verified.");
  }
  return usage;
}

async function createVercelSandbox(options: {
  persistent: false;
  timeout: number;
  resources: { vcpus: 1 };
  image: "vercel/sandbox/universal";
  networkPolicy: NetworkPolicy;
}): Promise<OpenCodeQwenSandbox> {
  const sandbox = await Sandbox.create(options as Parameters<typeof Sandbox.create>[0]);
  return sandbox as unknown as OpenCodeQwenSandbox;
}

async function runBoundedCommand(
  sandbox: OpenCodeQwenSandbox,
  options: { cmd: string; args: string[]; cwd: string },
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<OpenCodeQwenCommandResult> {
  if (signal?.aborted) throw new OpenCodeQwenRuntimeError("The OpenCode task was cancelled.");
  let timedOut = false;
  let aborted = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void sandbox.stop().catch(() => undefined);
  }, timeoutMs);
  const onAbort = () => {
    aborted = true;
    void sandbox.stop().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const result = await sandbox.runCommand(options);
    if (timedOut) throw new OpenCodeQwenRuntimeError("An OpenCode sandbox command exceeded its time limit.");
    if (aborted) throw new OpenCodeQwenRuntimeError("The OpenCode task was cancelled.");
    return result;
  } catch (error) {
    if (timedOut) throw new OpenCodeQwenRuntimeError("An OpenCode sandbox command exceeded its time limit.", { cause: error });
    if (aborted) throw new OpenCodeQwenRuntimeError("The OpenCode task was cancelled.", { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function readBounded(
  result: OpenCodeQwenCommandResult,
  stream: "stdout" | "stderr",
  maximumBytes: number,
): Promise<string> {
  const value = await result[stream]();
  if (Buffer.byteLength(value, "utf8") > maximumBytes) {
    throw new OpenCodeQwenRuntimeError(`OpenCode ${stream} exceeded its output limit.`);
  }
  return value;
}

/**
 * Runs OpenCode as a disposable coding engine with hosted Qwen inference.
 * The model credential stays in the Vercel egress firewall transform and is
 * never passed into the microVM, its environment, or its filesystem.
 *
 * This is deliberately gated on both the existing Qwen flag and a separate
 * OpenCode flag. A provider-side spend cap must be configured and confirmed
 * before the runtime can start. No sandbox is created when any gate is absent.
 */
export async function runOpenCodeQwenTask(
  input: OpenCodeQwenTaskInput,
  dependencies: OpenCodeQwenDependencies = {},
): Promise<OpenCodeQwenTaskResult> {
  const environment = getEnvironment(dependencies.environment);
  if (environment.ED_OPENCODE_QWEN_ENABLED !== "true") {
    throw new OpenCodeQwenRuntimeError("OpenCode with Qwen is disabled until explicitly enabled by an operator.");
  }
  if (environment.ED_OPEN_WEIGHT_MODEL_ENABLED !== "true") {
    throw new OpenCodeQwenRuntimeError("The hosted Qwen model route is disabled.");
  }
  if (environment.ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED !== "true") {
    throw new OpenCodeQwenRuntimeError("A provider-side Qwen spend cap must be configured and explicitly confirmed before execution.");
  }
  if (environment.VERCEL !== "1") {
    throw new OpenCodeQwenRuntimeError("The OpenCode Qwen runtime requires the configured Vercel sandbox host.");
  }
  const apiKey = environment.ED_OPEN_WEIGHT_OPENROUTER_API_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new OpenCodeQwenRuntimeError("A dedicated server-side Qwen/OpenRouter credential is required.");
  }

  validateTask(input);
  const createSandbox = dependencies.createSandbox ?? createVercelSandbox;
  const projectPrefix = workspaceFilePath(input.repository, input.files[0]!.path).path.split("/").slice(0, 3).join("/");
  const sandboxRoot = "/vercel/sandbox/engineering-director";
  const opencodeBinary = `${sandboxRoot}/.tools/opencode/node_modules/.bin/opencode`;
  const projectRoot = `${sandboxRoot}/${projectPrefix}`;
  const sandbox = await createSandbox({
    persistent: false,
    timeout: OPENCODE_QWEN_TIMEOUT_MS,
    resources: { vcpus: 1 },
    image: "vercel/sandbox/universal",
    networkPolicy: BOOTSTRAP_NETWORK_POLICY,
  });
  let taskError: unknown;
  const stopOnAbort = () => { void sandbox.stop().catch(() => undefined); };
  input.signal?.addEventListener("abort", stopOnAbort, { once: true });

  try {
    if (input.signal?.aborted) throw new OpenCodeQwenRuntimeError("The OpenCode task was cancelled.");
    await sandbox.mkDir(sandboxRoot);
    await sandbox.mkDir(`${sandboxRoot}/.tools`);
    await sandbox.mkDir(`${sandboxRoot}/.tools/opencode`);
    await sandbox.mkDir(projectRoot);
    await sandbox.writeFiles([
      {
        path: `${projectRoot}/opencode.json`,
        content: Buffer.from(JSON.stringify(createOpenCodeQwenConfig()), "utf8"),
      },
      ...input.files.map((file) => ({
        path: `${sandboxRoot}/${workspaceFilePath(input.repository, file.path).path}`,
        content: Buffer.from(file.content, "utf8"),
      })),
    ]);

    const install = await runBoundedCommand(sandbox, {
      cmd: "npm",
      args: [
        "install",
        "--prefix",
        `${sandboxRoot}/.tools/opencode`,
        `@opencode/cli@${OPENCODE_QWEN_CLI_VERSION}`,
      ],
      cwd: sandboxRoot,
    }, 120_000, input.signal);
    if (install.exitCode !== 0) {
      const detail = await readBounded(install, "stderr", 16_000);
      throw new OpenCodeQwenRuntimeError(
        `The pinned OpenCode CLI could not be installed: ${detail.slice(0, 2_000)}`,
      );
    }

    // Close the bootstrap network immediately after installation. During
    // inference, the VM can reach only OpenRouter, with the credential injected
    // by the firewall rather than stored in the VM.
    await sandbox.update({ networkPolicy: modelNetworkPolicy(apiKey) });

    const baseline = await runBoundedCommand(sandbox, {
      cmd: "bash",
      args: [
        "-lc",
        "git init -q && git add -A && git -c user.name='Engineering Director' -c user.email='engineering-director@localhost' commit -qm 'workspace baseline' && git rev-parse HEAD",
      ],
      cwd: projectRoot,
    }, 15_000, input.signal);
    if (baseline.exitCode !== 0) {
      const detail = await readBounded(baseline, "stderr", 8_000);
      throw new OpenCodeQwenRuntimeError(
        `The isolated workspace baseline could not be initialized: ${detail.slice(0, 1_000)}`,
      );
    }

    const baselineSha = (await readBounded(baseline, "stdout", 1_024)).trim();
    if (!/^[a-f0-9]{40}$/.test(baselineSha)) {
      throw new OpenCodeQwenRuntimeError("The isolated workspace baseline commit could not be verified.");
    }

    const execution = await runBoundedCommand(sandbox, {
      cmd: opencodeBinary,
      args: [
        "run",
        "--standalone",
        "--auto",
        "--format",
        "json",
        "--model",
        OPENCODE_QWEN_MODEL_REFERENCE,
        "--agent",
        "build",
        input.prompt,
      ],
      cwd: projectRoot,
    }, OPENCODE_QWEN_MODEL_RUN_TIMEOUT_MS, input.signal);
    const output = await readBounded(execution, "stdout", OPENCODE_QWEN_MAX_OUTPUT_BYTES);
    const stderr = await readBounded(execution, "stderr", 64_000);
    if (
      output.includes(apiKey) || stderr.includes(apiKey) ||
      containsHighConfidenceSecret(output) || containsHighConfidenceSecret(stderr)
    ) {
      throw new OpenCodeQwenRuntimeError("OpenCode output contains a high-confidence credential pattern and cannot be returned.");
    }
    if (execution.exitCode !== 0) {
      throw new OpenCodeQwenRuntimeError(`OpenCode exited with status ${execution.exitCode}: ${stderr.slice(0, 2_000)}`);
    }
    const usage = parseOpenCodeQwenUsage(output);

    const gitIntegrity = await runBoundedCommand(sandbox, {
      cmd: "bash",
      args: [
        "-lc",
        `test "$(git rev-parse HEAD)" = "${baselineSha}" && test -z "$(git remote)"`,
      ],
      cwd: projectRoot,
    }, 15_000, input.signal);
    if (gitIntegrity.exitCode !== 0) {
      throw new OpenCodeQwenRuntimeError("OpenCode changed the local Git baseline or configured a remote; refusing to return an untrusted diff.");
    }

    const changedPathsResult = await runBoundedCommand(sandbox, {
      cmd: "bash",
      args: [
        "-lc",
        "git add -N -- . && git diff --name-only --no-color HEAD -- .",
      ],
      cwd: projectRoot,
    }, 15_000, input.signal);
    if (changedPathsResult.exitCode !== 0) {
      throw new OpenCodeQwenRuntimeError("The changed workspace paths could not be validated.");
    }
    const changedPathsText = await readBounded(changedPathsResult, "stdout", 32_000);
    const changedPaths = changedPathsText.split("\n").filter(Boolean);
    if (changedPaths.length > 400 || changedPaths.some((path) => {
      try {
        workspaceFilePath(input.repository, path);
        return isUnsafeWorkspacePath(path);
      } catch {
        return true;
      }
    })) {
      throw new OpenCodeQwenRuntimeError("OpenCode produced a sensitive, policy-overriding, or unsafe file path.");
    }

    const diffResult = await runBoundedCommand(sandbox, {
      cmd: "bash",
      args: [
        "-lc",
        "git add -N -- . && git diff --no-ext-diff --no-color --binary HEAD -- . ':(exclude)opencode.json'",
      ],
      cwd: projectRoot,
    }, 15_000, input.signal);
    if (diffResult.exitCode !== 0) {
      throw new OpenCodeQwenRuntimeError("The isolated workspace diff could not be collected.");
    }
    const diff = await readBounded(diffResult, "stdout", OPENCODE_QWEN_MAX_DIFF_BYTES);
    if (diff.includes(apiKey) || containsHighConfidenceSecret(diff)) {
      throw new OpenCodeQwenRuntimeError("The OpenCode diff contains a high-confidence credential pattern and cannot be returned.");
    }

    return {
      engine: "opencode",
      provider: "openrouter",
      model: OPEN_WEIGHT_AGENT_MODEL_ID,
      cliVersion: OPENCODE_QWEN_CLI_VERSION,
      sourceCommit: input.sourceCommit,
      exitCode: execution.exitCode,
      output,
      stderr,
      usage,
      diff,
      durationLimitMs: OPENCODE_QWEN_TIMEOUT_MS,
      applicationBudgetTargetUsd: OPENCODE_QWEN_TASK_BUDGET_TARGET_USD,
    };
  } catch (error) {
    taskError = error;
    if (error instanceof OpenCodeQwenRuntimeError) throw error;
    throw new OpenCodeQwenRuntimeError("The isolated OpenCode/Qwen task failed.", { cause: error });
  } finally {
    let cleanupError: unknown;
    try {
      input.signal?.removeEventListener("abort", stopOnAbort);
      await sandbox.stop();
    } catch (error) {
      cleanupError = error;
    }
    if (!taskError && cleanupError) {
      throw new OpenCodeQwenRuntimeError("The OpenCode sandbox could not be fully cleaned up.", {
        cause: cleanupError,
      });
    }
  }
}
