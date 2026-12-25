import { describe, expect, it, vi } from "vitest";
import { generateText, stepCountIs } from "ai";
import { z } from "zod";
import {
  createOpenWeightAgentModelSelection,
  OPEN_WEIGHT_AGENT_CONTEXT_WINDOW_TOKENS,
  OPEN_WEIGHT_AGENT_MODEL_ID,
} from "./open-weight-model-provider.js";

describe("hosted open-weight agent model provider", () => {
  it("is disabled unless explicitly enabled", () => {
    expect(() => createOpenWeightAgentModelSelection({
      ED_OPEN_WEIGHT_OPENROUTER_API_KEY: "test-key",
    })).toThrow(/disabled/);
  });

  it("selects the pinned Qwen model through the fixed OpenRouter endpoint", () => {
    const selection = createOpenWeightAgentModelSelection({
      ED_OPEN_WEIGHT_MODEL_ENABLED: "true",
      ED_OPEN_WEIGHT_OPENROUTER_API_KEY: "test-key",
    });

    expect(selection.model.provider).toBe("openrouter-open-weight.chat");
    expect(selection.model.modelId).toBe(OPEN_WEIGHT_AGENT_MODEL_ID);
    expect(selection.modelContextWindowTokens).toBe(OPEN_WEIGHT_AGENT_CONTEXT_WINDOW_TOKENS);
    expect(selection.modelContextWindowTokens).toBe(32_000);
  });

  it("rejects missing or malformed server credentials", () => {
    expect(() => createOpenWeightAgentModelSelection({
      ED_OPEN_WEIGHT_MODEL_ENABLED: "true",
    })).toThrow(/ED_OPEN_WEIGHT_OPENROUTER_API_KEY/);
    expect(() => createOpenWeightAgentModelSelection({
      ED_OPEN_WEIGHT_MODEL_ENABLED: "true",
      ED_OPEN_WEIGHT_OPENROUTER_API_KEY: "bad\nkey",
    })).toThrow(/ED_OPEN_WEIGHT_OPENROUTER_API_KEY/);
  });

  it("keeps the API key on the fixed HTTPS provider endpoint and supports tool calls", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ role?: string }> };
      const hasToolResult = request.messages.some((message) => message.role === "tool");
      return new Response(JSON.stringify({
        id: hasToolResult ? "qwen-final" : "qwen-tool",
        object: "chat.completion",
        created: 1,
        model: OPEN_WEIGHT_AGENT_MODEL_ID,
        choices: [{
          index: 0,
          message: hasToolResult
            ? { role: "assistant", content: "Repository inspection complete." }
            : {
                role: "assistant",
                content: null,
                tool_calls: [{
                  id: "call_inspect_1",
                  type: "function",
                  function: { name: "inspect", arguments: JSON.stringify({ path: "README.md" }) },
                }],
              },
          finish_reason: hasToolResult ? "stop" : "tool_calls",
        }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const selection = createOpenWeightAgentModelSelection({
      ED_OPEN_WEIGHT_MODEL_ENABLED: "true",
      ED_OPEN_WEIGHT_OPENROUTER_API_KEY: "test-key",
    }, fetch);
    const execute = vi.fn(async ({ path }: { path: string }) => ({ path, inspected: true }));
    const result = await generateText({
      model: selection.model,
      prompt: "Inspect README.md.",
      tools: {
        inspect: {
          description: "Inspect a repository file.",
          inputSchema: z.object({ path: z.string() }),
          execute,
        },
      },
      stopWhen: stepCountIs(2),
    });

    expect(result.text).toBe("Repository inspection complete.");
    expect(execute).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer test-key");
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("error");
  });
});
