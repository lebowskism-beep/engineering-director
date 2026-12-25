/**
 * Retired hosted OpenCode/Qwen execution adapter.
 *
 * The former implementation required a metered OpenRouter model and a hosted
 * Vercel Sandbox. It is intentionally unavailable under the free-only $0
 * operating boundary. Keep the exported types during the transition so any
 * remaining callers fail closed rather than silently selecting a provider.
 */

type NetworkPolicy = {
  allow: Record<string, Array<{
    transform?: Array<{ headers: Record<string, string> }>;
  }>>;
};

export const OPENCODE_QWEN_CLI_VERSION = "2.6.7";
export const OPENCODE_QWEN_PROVIDER_ID = "retired";
export const OPENCODE_QWEN_MODEL_ID = "retired";
export const OPENCODE_QWEN_MODEL_REFERENCE = "retired/retired";
export const OPENCODE_QWEN_TASK_BUDGET_TARGET_USD = 0;
export const OPENCODE_QWEN_TIMEOUT_MS = 10 * 60 * 1000;
export const OPENCODE_QWEN_MODEL_RUN_TIMEOUT_MS = 5 * 60 * 1000;
export const OPENCODE_QWEN_MAX_PROMPT_BYTES = 32_000;
export const OPENCODE_QWEN_MAX_OUTPUT_BYTES = 256_000;
export const OPENCODE_QWEN_MAX_DIFF_BYTES = 220_000;

export interface OpenCodeQwenEnvironment {
  VERCEL?: string;
  ED_OPENCODE_QWEN_ENABLED?: string;
  ED_OPEN_WEIGHT_MODEL_ENABLED?: string;
  ED_OPEN_WEIGHT_OPENROUTER_API_KEY?: string;
  ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED?: string;
}

export interface OpenCodeQwenTaskInput {
  repository: string;
  sourceCommit: string;
  workspaceRevision: number;
  files: Array<{ path: string; content: string }>;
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
  model: "qwen/qwen3.5-35b-a3b";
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
  runCommand(options: { cmd: string; args: string[]; cwd: string }): Promise<OpenCodeQwenCommandResult>;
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
  constructor(message: string) {
    super(message);
    this.name = "OpenCodeQwenRuntimeError";
  }
}

const RETIRED_MESSAGE =
  "The hosted OpenCode/Qwen runtime has been retired. It required metered inference and hosted sandbox execution; no provider or sandbox was started.";

export function createOpenCodeQwenConfig(): Record<string, unknown> {
  throw new OpenCodeQwenRuntimeError(RETIRED_MESSAGE);
}

export function parseOpenCodeQwenUsage(_output: string): OpenCodeQwenUsage {
  throw new OpenCodeQwenRuntimeError(RETIRED_MESSAGE);
}

export async function runOpenCodeQwenTask(
  _input: OpenCodeQwenTaskInput,
  _dependencies: OpenCodeQwenDependencies = {},
): Promise<OpenCodeQwenTaskResult> {
  throw new OpenCodeQwenRuntimeError(RETIRED_MESSAGE);
}
