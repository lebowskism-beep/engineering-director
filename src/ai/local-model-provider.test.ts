import { describe, expect, it, vi } from "vitest";
import { generateText, stepCountIs, streamText } from "ai";
import { z } from "zod";
import {
  createLocalAgentModelSelection,
  createVerifiedLocalAgentModelSelection,
  isLocalModelRoutingEnabled,
  type LocalAgentModelEnvironment,
} from "./local-model-provider.js";

const validEnvironment: LocalAgentModelEnvironment = {
  ED_LOCAL_MODEL_PROVIDER: "ollama",
  ED_LOCAL_MODEL_BASE_URL: "http://127.0.0.1:11434",
  ED_LOCAL_MODEL_ID: "qwen3.5:9b",
  ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS: "8192",
};

describe("local Ollama agent model provider", () => {
  it("creates an Eve-compatible OpenAI-compatible model with explicit context size", () => {
    const selection = createLocalAgentModelSelection(validEnvironment);

    expect(selection.model.provider).toBe("ollama.chat");
    expect(selection.model.modelId).toBe("qwen3.5:9b");
    expect(selection.model.specificationVersion).toBe("v4");
    expect(selection.modelContextWindowTokens).toBe(8192);
  });

  it("routes locally only when the operator explicitly selects local mode", () => {
    expect(isLocalModelRoutingEnabled("local")).toBe(true);
    expect(isLocalModelRoutingEnabled("direct")).toBe(false);
    expect(isLocalModelRoutingEnabled(undefined)).toBe(false);
    expect(isLocalModelRoutingEnabled("")).toBe(false);
  });

  it("requires an explicit Ollama provider", () => {
    expect(() =>
      createLocalAgentModelSelection({
        ...validEnvironment,
        ED_LOCAL_MODEL_PROVIDER: undefined,
      }),
    ).toThrow('ED_LOCAL_MODEL_PROVIDER="ollama"');
  });

  it("requires a model identifier", () => {
    expect(() =>
      createLocalAgentModelSelection({
        ...validEnvironment,
        ED_LOCAL_MODEL_ID: "",
      }),
    ).toThrow("ED_LOCAL_MODEL_ID");
  });

  it.each([
    "https://user:pass@localhost:11434",
    "http://192.168.1.10:11434",
    "http://localhost:11434/custom",
    "http://localhost:11434?token=secret",
    "ftp://localhost:11434",
  ])("rejects unsafe or unsupported local model endpoint %s", (baseUrl) => {
    expect(() =>
      createLocalAgentModelSelection({
        ...validEnvironment,
        ED_LOCAL_MODEL_BASE_URL: baseUrl,
      }),
    ).toThrow("Local model URL");
  });

  it("accepts HTTPS endpoints for operator-managed remote runtimes", () => {
    const selection = createLocalAgentModelSelection({
      ...validEnvironment,
      ED_LOCAL_MODEL_BASE_URL: "https://ollama.internal.example/v1/",
    });
    expect(selection.model.modelId).toBe("qwen3.5:9b");
  });

  it("requires an explicit context length matching the runtime allocation", () => {
    expect(() =>
      createLocalAgentModelSelection({
        ...validEnvironment,
        ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS: undefined,
      }),
    ).toThrow("ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS");
  });

  it.each(["0", "1023", "2000001", "8192tokens", "1.5"])(
    "rejects invalid context window %s",
    (contextWindow) => {
      expect(() =>
        createLocalAgentModelSelection({
          ...validEnvironment,
          ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS: contextWindow,
        }),
      ).toThrow("ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS");
    },
  );

  it("requires a successful Ollama tool-capability preflight before selection", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ capabilities: ["completion", "tools"] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const selection = await createVerifiedLocalAgentModelSelection(
      { ...validEnvironment, ED_LOCAL_MODEL_API_KEY: "gateway-test-secret" },
      fetch,
    );

    expect(selection.model.modelId).toBe("qwen3.5:9b");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization"))
      .toBe("Bearer gateway-test-secret");
    expect(fetch).toHaveBeenCalledOnce();
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      "http://127.0.0.1:11434/api/show",
    );
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("refuses local routing when Ollama does not advertise tool support", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ capabilities: ["completion"] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(
      createVerifiedLocalAgentModelSelection(validEnvironment, fetch),
    ).rejects.toThrow("does not advertise tool-calling capability");
  });

  it("streams assistant text from the OpenAI-compatible endpoint", async () => {
    const events = [
      {
        id: "chatcmpl-stream",
        object: "chat.completion.chunk",
        created: 1,
        model: "qwen3.5:9b",
        choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
      },
      {
        id: "chatcmpl-stream",
        object: "chat.completion.chunk",
        created: 1,
        model: "qwen3.5:9b",
        choices: [{ index: 0, delta: { content: "Hello from local." }, finish_reason: null }],
      },
      {
        id: "chatcmpl-stream",
        object: "chat.completion.chunk",
        created: 1,
        model: "qwen3.5:9b",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      },
    ];
    const body = [
      ...events.map((event) => `data: ${JSON.stringify(event)}`),
      "data: [DONE]",
      "",
      "",
    ].join("\n\n");
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );
    const selection = createLocalAgentModelSelection(validEnvironment, fetch);

    const result = streamText({
      model: selection.model,
      prompt: "Say hello.",
      maxOutputTokens: 32,
    });

    await expect(result.text).resolves.toBe("Hello from local.");
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("propagates cancellation to the local model HTTP request", async () => {
    const controller = new AbortController();
    const requestState: { signal?: AbortSignal } = {};
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          requestState.signal = init?.signal as AbortSignal;
          requestState.signal.addEventListener(
            "abort",
            () => reject(requestState.signal?.reason),
            { once: true },
          );
        }),
    );
    const selection = createLocalAgentModelSelection(validEnvironment, fetch);
    const generation = generateText({
      model: selection.model,
      prompt: "This request will be cancelled.",
      abortSignal: controller.signal,
    });

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    controller.abort();

    await expect(generation).rejects.toThrow();
    expect(requestState.signal?.aborted).toBe(true);
  });

  it("uses the OpenAI-compatible tool-call protocol and executes the tool result", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(
      async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as {
          model: string;
          messages: Array<{ role?: string }>;
          tools?: unknown[];
        };
        expect(request.model).toBe("qwen3.5:9b");

        const hasToolResult = request.messages.some(
          (message) => message.role === "tool",
        );
        return new Response(
          JSON.stringify({
            id: hasToolResult ? "response-final" : "response-tool",
            object: "chat.completion",
            created: 1,
            model: "qwen3.5:9b",
            choices: [
              {
                index: 0,
                message: hasToolResult
                  ? { role: "assistant", content: "It is sunny in Houston." }
                  : {
                      role: "assistant",
                      content: null,
                      tool_calls: [
                        {
                          id: "call_weather_1",
                          type: "function",
                          function: {
                            name: "lookup_weather",
                            arguments: JSON.stringify({ city: "Houston" }),
                          },
                        },
                      ],
                    },
                finish_reason: hasToolResult ? "stop" : "tool_calls",
              },
            ],
            usage: {
              prompt_tokens: 12,
              completion_tokens: 8,
              total_tokens: 20,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );

    const selection = createLocalAgentModelSelection(validEnvironment, fetch);
    const execute = vi.fn(async ({ city }: { city: string }) => ({
      city,
      condition: "sunny",
    }));

    const result = await generateText({
      model: selection.model,
      prompt: "What is the weather in Houston?",
      tools: {
        lookup_weather: {
          description: "Look up weather for a city.",
          inputSchema: z.object({ city: z.string() }),
          execute,
        },
      },
      stopWhen: stepCountIs(2),
    });

    expect(result.text).toBe("It is sunny in Houston.");
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith(
      { city: "Houston" },
      expect.objectContaining({ toolCallId: "call_weather_1" }),
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    const firstRequest = JSON.parse(
      String(fetch.mock.calls[0]?.[1]?.body),
    ) as { tools?: unknown[] };
    expect(firstRequest.tools).toHaveLength(1);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      "http://127.0.0.1:11434/v1/chat/completions",
    );
  });
});
