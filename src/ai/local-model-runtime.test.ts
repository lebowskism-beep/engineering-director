import { describe, expect, it, vi } from "vitest";
import { probeOllamaModel } from "./local-model-runtime.js";

function response(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Ollama local model capability preflight", () => {
  it("accepts an installed model that advertises tool calling", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response({ capabilities: ["completion", "tools", "thinking", "tools"] }),
    );

    await expect(probeOllamaModel({
      baseUrl: "http://127.0.0.1:11434",
      model: "qwen3.5:9b",
      fetch,
    })).resolves.toEqual({
      ok: true,
      provider: "ollama",
      model: "qwen3.5:9b",
      capabilities: ["completion", "thinking", "tools"],
      toolCallingAdvertised: true,
    });

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("http://127.0.0.1:11434/api/show");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "qwen3.5:9b",
      verbose: false,
    });
    expect(init?.cache).toBe("no-store");
  });

  it("sends an optional gateway bearer credential without exposing it in the result", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response({ capabilities: ["completion", "tools"] }),
    );

    await expect(probeOllamaModel({
      baseUrl: "https://ollama.internal.example",
      model: "qwen3.5:9b",
      apiKey: "server-only-secret",
      fetch,
    })).resolves.toMatchObject({ ok: true });

    const init = fetch.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer server-only-secret");
  });

  it("rejects malformed gateway credentials without contacting the runtime", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();

    await expect(probeOllamaModel({
      baseUrl: "https://ollama.internal.example",
      model: "qwen3.5:9b",
      apiKey: "bad\\ncredential",
      fetch,
    })).resolves.toMatchObject({ ok: false, reason: "invalid_configuration" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects models that do not advertise tools", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response({ capabilities: ["completion", "thinking"] }),
    );

    await expect(probeOllamaModel({
      baseUrl: "http://localhost:11434",
      model: "model-without-tools",
      fetch,
    })).resolves.toMatchObject({
      ok: false,
      reason: "tools_not_supported",
    });
  });

  it("fails closed when the configured model is missing", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response({ error: "model not found" }, 404),
    );

    await expect(probeOllamaModel({
      baseUrl: "http://localhost:11434",
      model: "missing-model",
      fetch,
    })).resolves.toMatchObject({
      ok: false,
      reason: "model_not_found",
    });
  });

  it.each([
    "",
    "not a URL",
    "ftp://localhost:11434",
    "http://user:password@localhost:11434",
    "http://localhost:11434?token=secret",
    "http://localhost:11434#fragment",
  ])("rejects invalid endpoint configuration: %s", async (baseUrl) => {
    const fetch = vi.fn<typeof globalThis.fetch>();

    await expect(probeOllamaModel({
      baseUrl,
      model: "qwen3.5:9b",
      fetch,
    })).resolves.toMatchObject({
      ok: false,
      reason: "invalid_configuration",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects an invalid model identifier without contacting the runtime", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();

    await expect(probeOllamaModel({
      baseUrl: "http://localhost:11434",
      model: "bad\nmodel",
      fetch,
    })).resolves.toMatchObject({
      ok: false,
      reason: "invalid_configuration",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports unreachable runtimes without leaking provider details", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(
      new Error("private host and credentials"),
    );

    await expect(probeOllamaModel({
      baseUrl: "http://localhost:11434",
      model: "qwen3.5:9b",
      fetch,
    })).resolves.toMatchObject({
      ok: false,
      reason: "unreachable",
      message: "The configured local model runtime could not be reached.",
    });
  });

  it("rejects malformed capability responses", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response({ capabilities: ["tools", 42] }),
    );

    await expect(probeOllamaModel({
      baseUrl: "http://localhost:11434",
      model: "qwen3.5:9b",
      fetch,
    })).resolves.toMatchObject({
      ok: false,
      reason: "invalid_response",
    });
  });
});
