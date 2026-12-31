import { z } from "zod";
import {
  AxiomTaskRequestSchema,
  AxiomTaskResultSchema,
  type AxiomTaskRequest,
  type AxiomTaskResult,
} from "./task-protocol.js";

const ChatCompletionSchema = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string().max(10_000) }).passthrough(),
  }).passthrough()).min(1),
}).passthrough();

export interface LocalTaskExecutorOptions {
  /** Ollama OpenAI-compatible API origin, normally http://127.0.0.1:11434/v1. */
  baseUrl: string;
  model: string;
  runtimeVersion: string;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

function validateLocalBaseUrl(value: string): URL {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if (
    url.protocol !== "http:" ||
    !loopback ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Local task execution requires an HTTP loopback Ollama URL without credentials.");
  }
  return url;
}

/**
 * Executes bounded text-only tasks with the local Ollama model.
 * No tools, shell, filesystem, browser, or network capabilities are exposed.
 */
export class LocalTaskExecutor {
  private readonly baseUrl: URL;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(private readonly options: LocalTaskExecutorOptions) {
    this.baseUrl = validateLocalBaseUrl(options.baseUrl);
    if (!options.model || options.model.length > 120) {
      throw new Error("A local model identifier is required.");
    }
    if (!options.runtimeVersion || options.runtimeVersion.length > 80) {
      throw new Error("A runtime version is required.");
    }
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1_000 || this.timeoutMs > 300_000) {
      throw new Error("Local task timeout must be between 1000 and 300000 milliseconds.");
    }
  }

  async execute(input: AxiomTaskRequest, signal?: AbortSignal): Promise<AxiomTaskResult> {
    const task = AxiomTaskRequestSchema.parse(input);
    const startedAt = this.now();
    if (task.expiresAt <= startedAt) throw new Error("The Axiom task has expired.");

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const abortFromCaller = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abortFromCaller, { once: true });
    if (signal?.aborted) controller.abort(signal.reason);

    try {
      const apiBase = this.baseUrl.href.endsWith("/") ? this.baseUrl.href : `${this.baseUrl.href}/`;
      const response = await this.fetchImpl(new URL("chat/completions", apiBase), {
        method: "POST",
        headers: { "content-type": "application/json", "accept": "application/json" },
        body: JSON.stringify({
          model: this.options.model,
          stream: false,
          temperature: 0.2,
          max_tokens: 2_048,
          messages: [
            {
              role: "system",
              content: "You are the local reasoning engine for Axiom. Complete the user's text task and return a concise, factual result. You have no tools or external capabilities. Do not claim to have executed actions, accessed files, or inspected systems unless their contents were provided in the task.",
            },
            { role: "user", content: task.prompt },
          ],
        }),
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Local Ollama request failed with HTTP ${response.status}.`);
      }
      const value = ChatCompletionSchema.parse(await response.json());
      const output = value.choices[0]!.message.content.trim();
      if (!output) throw new Error("The local model returned an empty result.");
      const completedAt = this.now();
      if (task.expiresAt <= completedAt) {
        throw new Error("The Axiom task expired before local execution completed.");
      }
      return AxiomTaskResultSchema.parse({
        protocolVersion: 1,
        messageType: "task_result",
        taskId: task.taskId,
        correlationId: task.correlationId,
        status: "succeeded",
        output,
        runtimeVersion: this.options.runtimeVersion,
        model: this.options.model,
        completedAt,
      });
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abortFromCaller);
    }
  }
}
