import { describe, expect, it, vi } from "vitest";
import { LocalTaskExecutor } from "./local-task-executor.js";

const task = {
  grantId: "30000000-0000-4000-8000-000000000003",
  protocolVersion: 1 as const,
  messageType: "task_request" as const,
  taskId: "10000000-0000-4000-8000-000000000001",
  correlationId: "20000000-0000-4000-8000-000000000002",
  idempotencyKey: "40000000-0000-4000-8000-000000000004",
  prompt: "Summarize the supplied runtime state.",
  issuedAt: 1_800_000_000_000,
  expiresAt: 1_800_000_300_000,
};

describe("LocalTaskExecutor", () => {
  it("sends bounded text-only work to the configured local Ollama model", async () => {
    const fetch = vi.fn(async (_input: URL | RequestInfo, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("qwen35-9b-8k:latest");
      expect(body.stream).toBe(false);
      expect(body.messages).toHaveLength(2);
      expect(body.messages[1].content).toBe(task.prompt);
      expect(body.tools).toBeUndefined();
      return Response.json({ choices: [{ message: { content: "Runtime is ready." } }] });
    });
    const executor = new LocalTaskExecutor({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen35-9b-8k:latest",
      runtimeVersion: "0.1.0",
      fetch: fetch as typeof globalThis.fetch,
      now: () => task.issuedAt + 1_000,
    });

    await expect(executor.execute(task)).resolves.toMatchObject({
      messageType: "task_result",
      taskId: task.taskId,
      correlationId: task.correlationId,
      status: "succeeded",
      output: "Runtime is ready.",
      model: "qwen35-9b-8k:latest",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]![0])).toBe("http://127.0.0.1:11434/v1/chat/completions");
  });

  it("rejects expired tasks without calling Ollama", async () => {
    const fetch = vi.fn();
    const executor = new LocalTaskExecutor({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen35-9b-8k:latest",
      runtimeVersion: "0.1.0",
      fetch: fetch as typeof globalThis.fetch,
      now: () => task.expiresAt,
    });
    await expect(executor.execute(task)).rejects.toThrow(/expired/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects non-loopback model endpoints", () => {
    expect(() => new LocalTaskExecutor({
      baseUrl: "https://api.example.com/v1",
      model: "qwen35-9b-8k:latest",
      runtimeVersion: "0.1.0",
    })).toThrow(/loopback Ollama URL/);
  });

  it("rejects empty model output", async () => {
    const executor = new LocalTaskExecutor({
      baseUrl: "http://localhost:11434/v1",
      model: "qwen35-9b-8k:latest",
      runtimeVersion: "0.1.0",
      fetch: (async () => Response.json({ choices: [{ message: { content: "  " } }] })) as typeof fetch,
      now: () => task.issuedAt + 1_000,
    });
    await expect(executor.execute(task)).rejects.toThrow(/empty result/);
  });
});
