import { describe, expect, it, vi } from "vitest";
import { generateText, stepCountIs, streamText } from "ai";
import { z } from "zod";
import {
  createGroqAgentModelSelection,
  GROQ_AGENT_CONTEXT_WINDOW_TOKENS,
  GROQ_FALLBACK_MODEL_ID,
} from "./groq-model-provider.js";

type MockFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

describe("Groq free hosted agent model provider", () => {
  it("uses the fixed Groq endpoint and reviewed model with a conservative context", () => {
    const selection = createGroqAgentModelSelection(GROQ_FALLBACK_MODEL_ID, "test-session", { GROQ_API_KEY: "test-key", GROQ_FREE_PLAN_CONFIRMED: "true" });

    expect(selection.model.provider).toBe("groq.chat");
    expect(selection.model.modelId).toBe(GROQ_FALLBACK_MODEL_ID);
    expect(selection.modelContextWindowTokens).toBe(GROQ_AGENT_CONTEXT_WINDOW_TOKENS);
    expect(selection.modelContextWindowTokens).toBe(131_072);
    expect(selection.reasoningEffort).toBe("medium");
  });

  it("fails closed when the server-side API key is missing or malformed", () => {
    expect(() => createGroqAgentModelSelection(GROQ_FALLBACK_MODEL_ID, "test-session", { GROQ_FREE_PLAN_CONFIRMED: "true" })).toThrow("GROQ_API_KEY");
    expect(() => createGroqAgentModelSelection(GROQ_FALLBACK_MODEL_ID, "test-session", { GROQ_API_KEY: "  ", GROQ_FREE_PLAN_CONFIRMED: "true" })).toThrow("GROQ_API_KEY");
    expect(() => createGroqAgentModelSelection(GROQ_FALLBACK_MODEL_ID, "test-session", { GROQ_API_KEY: "bad\nkey", GROQ_FREE_PLAN_CONFIRMED: "true" })).toThrow("GROQ_API_KEY");
  });

  it("streams assistant text and sends the key only to the fixed HTTPS endpoint", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => new Response("unused")).mockResolvedValue(
      new Response(
        [
          `data: ${JSON.stringify({ id: "groq-stream", object: "chat.completion.chunk", created: 1, model: GROQ_FALLBACK_MODEL_ID, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })}`,
          `data: ${JSON.stringify({ id: "groq-stream", object: "chat.completion.chunk", created: 1, model: GROQ_FALLBACK_MODEL_ID, choices: [{ index: 0, delta: { content: "Hello from Groq." }, finish_reason: null }] })}`,
          `data: ${JSON.stringify({ id: "groq-stream", object: "chat.completion.chunk", created: 1, model: GROQ_FALLBACK_MODEL_ID, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } })}`,
          "data: [DONE]", "", "",
        ].join("\n\n"),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );
    const reserve = vi.fn(async (_input: Parameters<NonNullable<Parameters<typeof createGroqAgentModelSelection>[4]>>[0]) => ({ requestKey: "00000000-0000-4000-8000-000000000001", idempotencyKey: "a".repeat(64), estimatedTokens: 64, estimatedNeurons: 0 }));
    const selection = createGroqAgentModelSelection(GROQ_FALLBACK_MODEL_ID, "test-session", { GROQ_API_KEY: "test-key", GROQ_FREE_PLAN_CONFIRMED: "true" }, fetch, reserve, vi.fn(async () => undefined), "reasoning");

    const result = streamText({
      model: selection.model,
      prompt: "Say hello.",
      maxOutputTokens: 32,
    });

    await expect(result.text).resolves.toBe("Hello from Groq.");
    expect(reserve).toHaveBeenCalledOnce();
    expect(reserve.mock.calls[0]?.[0].idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
    expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0]!);
    expect(fetch).toHaveBeenCalledOnce();
    const streamedBody = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as { reasoning_effort?: string; reasoning_format?: string };
    expect(streamedBody.reasoning_effort).toBe("high");
    expect(streamedBody.reasoning_format).toBe("hidden");
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      "https://api.groq.com/openai/v1/chat/completions",
    );
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization"))
      .toBe("Bearer test-key");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("x-engineering-director-request-key"))
      .toBe("00000000-0000-4000-8000-000000000001");
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("supports the OpenAI-compatible function tool loop used by the agent", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const request = JSON.parse(String(init?.body)) as {
          model: string;
          messages: Array<{ role?: string }>;
          tools?: unknown[];
          reasoning_effort?: string;
          reasoning_format?: string;
        };
        expect(request.model).toBe(GROQ_FALLBACK_MODEL_ID);
        expect(request.reasoning_effort).toBe("high");
        expect(request.reasoning_format).toBe("hidden");
        const hasToolResult = request.messages.some((message) => message.role === "tool");
        return new Response(
          JSON.stringify({
            id: hasToolResult ? "groq-final" : "groq-tool",
            object: "chat.completion",
            created: 1,
            model: GROQ_FALLBACK_MODEL_ID,
            choices: [{
              index: 0,
              message: hasToolResult
                ? { role: "assistant", content: "The result is 42." }
                : {
                    role: "assistant",
                    content: null,
                    tool_calls: [{
                      id: "call_calculate_1",
                      type: "function",
                      function: {
                        name: "calculate",
                        arguments: JSON.stringify({ value: 42 }),
                      },
                    }],
                  },
              finish_reason: hasToolResult ? "stop" : "tool_calls",
            }],
            usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
    });
    const reserve = vi.fn(async (_input: Parameters<NonNullable<Parameters<typeof createGroqAgentModelSelection>[4]>>[0]) => ({ requestKey: "00000000-0000-4000-8000-000000000001", idempotencyKey: "a".repeat(64), estimatedTokens: 64, estimatedNeurons: 0 }));
    const selection = createGroqAgentModelSelection(GROQ_FALLBACK_MODEL_ID, "test-session", { GROQ_API_KEY: "test-key", GROQ_FREE_PLAN_CONFIRMED: "true" }, fetch, reserve, vi.fn(async () => undefined), "reasoning");
    const execute = vi.fn(async ({ value }: { value: number }) => ({ value }));

    const result = await generateText({
      model: selection.model,
      prompt: "Calculate 42.",
      tools: {
        calculate: {
          description: "Return the supplied number.",
          inputSchema: z.object({ value: z.number() }),
          execute,
        },
      },
      stopWhen: stepCountIs(2),
    });

    expect(result.text).toBe("The result is 42.");
    expect(execute).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(reserve.mock.calls[0]?.[0].idempotencyKey).not.toBe(reserve.mock.calls[1]?.[0].idempotencyKey);
    const firstRequest = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as {
      tools?: unknown[];
    };
    expect(firstRequest.tools).toHaveLength(1);
  });
});

describe("Groq reasoning effort policy", () => {
  it("maps complex reasoning to high effort and implementation to medium", () => {
    const environment = { GROQ_API_KEY: "test-key", GROQ_FREE_PLAN_CONFIRMED: "true" };
    expect(createGroqAgentModelSelection("qwen/qwen3.8-27b", "task-step-00000001", environment, globalThis.fetch, undefined, undefined, "reasoning").reasoningEffort).toBe("high");
    expect(createGroqAgentModelSelection("qwen/qwen3.8-27b", "task-step-00000002", environment, globalThis.fetch, undefined, undefined, "workhorse").reasoningEffort).toBe("medium");
    expect(createGroqAgentModelSelection("qwen/qwen3.8-27b", "task-step-00000003", environment, globalThis.fetch, undefined, undefined, "compact").reasoningEffort).toBe("low");
    expect(createGroqAgentModelSelection("qwen/qwen3.8-27b", "task-step-00000004", environment, globalThis.fetch, undefined, undefined, "small").reasoningEffort).toBe("none");
    expect(createGroqAgentModelSelection(GROQ_FALLBACK_MODEL_ID, "task-step-00000005", environment, globalThis.fetch, undefined, undefined, "small").reasoningEffort).toBe("low");
  });
});
