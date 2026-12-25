import { describe, expect, it, vi } from "vitest";
import { streamText } from "ai";
import {
  createNemotronAgentModelSelection,
  NEMOTRON_AGENT_CONTEXT_WINDOW_TOKENS,
} from "./nemotron-model-provider.js";
import { NEMOTRON_AGENT_MODEL_ID } from "./model-catalog.js";

describe("Nemotron free hosted agent model provider", () => {
  it("pins the NVIDIA Nemotron free model through the fixed OpenRouter endpoint", () => {
    const selection = createNemotronAgentModelSelection({ OPENROUTER_API_KEY: "test-key" });
    expect(selection.model.provider).toBe("openrouter-nemotron-free.chat");
    expect(selection.model.modelId).toBe(NEMOTRON_AGENT_MODEL_ID);
    expect(selection.model.modelId).toBe("nvidia/nemotron-3.5-lightning:free");
    expect(selection.modelContextWindowTokens).toBe(NEMOTRON_AGENT_CONTEXT_WINDOW_TOKENS);
    expect(selection.modelContextWindowTokens).toBe(32_000);
  });

  it("fails closed when the server-side OpenRouter key is missing or malformed", () => {
    expect(() => createNemotronAgentModelSelection({})).toThrow("OPENROUTER_API_KEY");
    expect(() => createNemotronAgentModelSelection({ OPENROUTER_API_KEY: "  " })).toThrow("OPENROUTER_API_KEY");
    expect(() => createNemotronAgentModelSelection({ OPENROUTER_API_KEY: "bad\\nkey" })).toThrow("OPENROUTER_API_KEY");
  });

  it("streams from the fixed :free model and never follows redirects", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        [
          `data: ${JSON.stringify({ id: "nemotron-stream", object: "chat.completion.chunk", created: 1, model: NEMOTRON_AGENT_MODEL_ID, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })}`,
          `data: ${JSON.stringify({ id: "nemotron-stream", object: "chat.completion.chunk", created: 1, model: NEMOTRON_AGENT_MODEL_ID, choices: [{ index: 0, delta: { content: "Hello from NVIDIA Nemotron." }, finish_reason: null }] })}`,
          `data: ${JSON.stringify({ id: "nemotron-stream", object: "chat.completion.chunk", created: 1, model: NEMOTRON_AGENT_MODEL_ID, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } })}`,
          "data: [DONE]", "", "",
        ].join("\\n\\n"),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );
    const selection = createNemotronAgentModelSelection({ OPENROUTER_API_KEY: "test-key" }, fetch);
    const result = streamText({ model: selection.model, prompt: "Say hello.", maxOutputTokens: 32 });
    await expect(result.text).resolves.toBe("Hello from NVIDIA Nemotron.");
    expect(fetch).toHaveBeenCalledOnce();
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer test-key");
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as { model: string };
    expect(body.model).toBe(NEMOTRON_AGENT_MODEL_ID);
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("error");
  });
});
