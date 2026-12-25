import { describe, expect, it, vi } from "vitest";
import { generateText, stepCountIs, streamText } from "ai";
import { z } from "zod";
import {
  createOpenRouterAgentModelSelection,
  OPENROUTER_AGENT_CONTEXT_WINDOW_TOKENS,
  OPENROUTER_AGENT_MODEL_ID,
  OPENROUTER_NEMOTRON_CONTEXT_WINDOW_TOKENS,
  readOpenRouterFreeQuota,
} from "./openrouter-model-provider.js";

function withQuota(fetch: typeof globalThis.fetch, remaining = 49): typeof globalThis.fetch {
  return async (input, init) => {
    if (String(input).endsWith("/key")) {
      return Response.json({ data: { free_model_daily_requests: { used: 50 - remaining, limit: 50, remaining } } });
    }
    return fetch(input, init);
  };
}

describe("OpenRouter free hosted agent model provider", () => {
  it("uses the free-model router by default and keeps pinned models available", () => {
    const selection = createOpenRouterAgentModelSelection({ OPENROUTER_API_KEY: "test-key" });
    expect(selection.model.provider).toBe("openrouter.chat");
    expect(selection.model.modelId).toBe(OPENROUTER_AGENT_MODEL_ID);
    expect(selection.model.modelId).toBe("openrouter/free");
    expect(selection.modelContextWindowTokens).toBe(OPENROUTER_AGENT_CONTEXT_WINDOW_TOKENS);
    expect(selection.modelContextWindowTokens).toBe(32_000);

    const pinned = createOpenRouterAgentModelSelection(
      { OPENROUTER_API_KEY: "alternate-model-key" },
      undefined,
      "nvidia/nemotron-3.5-lightning:free",
    );
    expect(pinned.model.modelId).toBe("nvidia/nemotron-3.5-lightning:free");
    expect(pinned.modelContextWindowTokens).toBe(OPENROUTER_NEMOTRON_CONTEXT_WINDOW_TOKENS);
    const alternate = createOpenRouterAgentModelSelection(
      { OPENROUTER_API_KEY: "alternate-model-key-2" },
      undefined,
      "z-ai/glm-5.3:free",
    );
    expect(alternate.modelContextWindowTokens).toBe(OPENROUTER_AGENT_CONTEXT_WINDOW_TOKENS);
  });

  it("applies Nemotron sampling defaults only when that pinned model is selected", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        id: "nemotron-response",
        object: "chat.completion",
        created: 1,
        model: "nvidia/nemotron-3.5-lightning:free",
        choices: [{ index: 0, message: { role: "assistant", content: "Ready." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
      }),
    );
    const selection = createOpenRouterAgentModelSelection(
      { OPENROUTER_API_KEY: "pinned-nemotron-test-key" },
      withQuota(fetch),
      "nvidia/nemotron-3.5-lightning:free",
    );
    const result = await generateText({ model: selection.model, prompt: "Say ready.", maxRetries: 0 });
    expect(result.text).toBe("Ready.");
    const request = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as { temperature?: number; top_p?: number };
    expect(request.temperature).toBe(1);
    expect(request.top_p).toBe(0.95);
  });

  it("reads the provider-reported free quota and blocks inference at zero until UTC reset", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const quota = await readOpenRouterFreeQuota("quota-test-key", withQuota(fetch, 7));
    expect(quota).toMatchObject({ used: 43, limit: 50, remaining: 7 });
    expect(quota.resetAt).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);

    const selection = createOpenRouterAgentModelSelection(
      { OPENROUTER_API_KEY: "exhausted-test-key" },
      withQuota(fetch, 0),
    );
    const result = streamText({ model: selection.model, prompt: "Do not send this.", maxRetries: 0 });
    await expect(result.text).rejects.toThrow(/reached today's OpenRouter free-model request limit/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not re-poll the quota endpoint after the daily limit is known to be exhausted", async () => {
    const quotaCheck = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({ data: { free_model_daily_requests: { used: 50, limit: 50, remaining: 0 } } }),
    );
    const upstream = vi.fn<typeof globalThis.fetch>();
    const fetch: typeof globalThis.fetch = (input, init) =>
      String(input).endsWith("/key") ? quotaCheck(input, init) : upstream(input, init);
    const selection = createOpenRouterAgentModelSelection({ OPENROUTER_API_KEY: "daily-cooldown-test-key" }, fetch);

    const first = streamText({ model: selection.model, prompt: "First attempt.", maxRetries: 0 });
    await expect(first.text).rejects.toThrow(/reached today's OpenRouter free-model request limit/);
    const second = streamText({ model: selection.model, prompt: "Second attempt.", maxRetries: 0 });
    await expect(second.text).rejects.toThrow(/paused until .* UTC/);
    expect(quotaCheck).toHaveBeenCalledOnce();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("fails closed when the server-side API key is missing or malformed", () => {
    expect(() => createOpenRouterAgentModelSelection({})).toThrow("OPENROUTER_API_KEY");
    expect(() => createOpenRouterAgentModelSelection({ OPENROUTER_API_KEY: "  " })).toThrow("OPENROUTER_API_KEY");
    expect(() => createOpenRouterAgentModelSelection({ OPENROUTER_API_KEY: "bad\nkey" })).toThrow("OPENROUTER_API_KEY");
  });

  it("streams assistant text and sends the key only to the fixed HTTPS endpoint", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        [
          `data: ${JSON.stringify({ id: "or-stream", object: "chat.completion.chunk", created: 1, model: OPENROUTER_AGENT_MODEL_ID, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })}`,
          `data: ${JSON.stringify({ id: "or-stream", object: "chat.completion.chunk", created: 1, model: OPENROUTER_AGENT_MODEL_ID, choices: [{ index: 0, delta: { content: "Hello from OpenRouter." }, finish_reason: null }] })}`,
          `data: ${JSON.stringify({ id: "or-stream", object: "chat.completion.chunk", created: 1, model: OPENROUTER_AGENT_MODEL_ID, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } })}`,
          "data: [DONE]", "", "",
        ].join("\n\n"),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );
    const selection = createOpenRouterAgentModelSelection({ OPENROUTER_API_KEY: "test-key" }, withQuota(fetch));
    const result = streamText({ model: selection.model, prompt: "Say hello.", maxOutputTokens: 32, maxRetries: 0 });

    await expect(result.text).resolves.toBe("Hello from OpenRouter.");
    expect(fetch).toHaveBeenCalledOnce();
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer test-key");
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("error");
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).model).toBe("openrouter/free");
  });

  it("logs only safe upstream rate-limit headers when OpenRouter returns 429", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "private provider response" } }), {
        status: 429,
        headers: {
          "content-type": "application/json",
          "retry-after": "60",
          "x-ratelimit-limit": "50",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "2026-12-24T06:00:00Z",
          "x-request-id": "request-safe-id",
        },
      }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const selection = createOpenRouterAgentModelSelection({ OPENROUTER_API_KEY: "rate-limit-test-key" }, withQuota(fetch));
      const result = streamText({ model: selection.model, prompt: "Do not log this prompt.", maxRetries: 0 });
      await expect(result.text).rejects.toThrow();
      expect(warn).toHaveBeenCalledWith(
        "[openrouter] free-model request rate-limited",
        expect.objectContaining({
          retryAfter: "60",
          rateLimit: "50",
          rateLimitRemaining: "0",
          rateLimitReset: "2026-12-24T06:00:00Z",
          requestId: "request-safe-id",
        }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain("test-key");
      expect(JSON.stringify(warn.mock.calls)).not.toContain("Do not log this prompt.");
      expect(JSON.stringify(warn.mock.calls)).not.toContain("private provider response");
    } finally {
      warn.mockRestore();
    }
  });

  it("supports the function tool loop required by the agent", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ role?: string }>; tools?: unknown[] };
      expect(request.model).toBe(OPENROUTER_AGENT_MODEL_ID);
      const hasToolResult = request.messages.some((message) => message.role === "tool");
      return new Response(JSON.stringify({
        id: hasToolResult ? "or-final" : "or-tool",
        object: "chat.completion",
        created: 1,
        model: OPENROUTER_AGENT_MODEL_ID,
        choices: [{
          index: 0,
          message: hasToolResult
            ? { role: "assistant", content: "The result is 42." }
            : { role: "assistant", content: null, tool_calls: [{ id: "call_calculate_1", type: "function", function: { name: "calculate", arguments: JSON.stringify({ value: 42 }) } }] },
          finish_reason: hasToolResult ? "stop" : "tool_calls",
        }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const selection = createOpenRouterAgentModelSelection({ OPENROUTER_API_KEY: "tool-test-key" }, withQuota(fetch));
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
    const firstRequest = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as { tools?: unknown[] };
    expect(firstRequest.tools).toHaveLength(1);
  });
});
