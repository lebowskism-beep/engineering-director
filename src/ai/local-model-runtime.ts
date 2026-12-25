export type LocalModelProbeFailure =
  | "invalid_configuration"
  | "unreachable"
  | "model_not_found"
  | "tools_not_supported"
  | "invalid_response";

export type LocalModelProbeResult =
  | {
      readonly ok: true;
      readonly provider: "ollama";
      readonly model: string;
      readonly capabilities: readonly string[];
      readonly toolCallingAdvertised: true;
    }
  | {
      readonly ok: false;
      readonly provider: "ollama";
      readonly model: string;
      readonly reason: LocalModelProbeFailure;
      readonly message: string;
    };

export interface LocalModelProbeOptions {
  /** Server-only operator configuration. Never accept this value from a client request. */
  readonly baseUrl: string;
  readonly model: string;
  /** Optional server-side bearer credential for an authenticated HTTPS gateway. */
  readonly apiKey?: string;
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * Inspect an operator-configured Ollama model before advertising local agent mode.
 *
 * This is a capability preflight, not proof that the model behaves correctly
 * with Eve's tool protocol. End-to-end adapter and task evaluations are still
 * required before enabling local model execution.
 */
export async function probeOllamaModel(
  options: LocalModelProbeOptions,
): Promise<LocalModelProbeResult> {
  const model = options.model.trim();
  const apiKey = options.apiKey?.trim();
  let endpoint: URL;

  try {
    if (!model || model.length > 200 || /[\r\n\0]/.test(model)) {
      throw new Error("Invalid model identifier.");
    }
    endpoint = new URL(options.baseUrl);
    if (
      (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error("Invalid local model endpoint.");
    }
    endpoint.pathname = endpoint.pathname.replace(/\/$/, "");
    if (apiKey && (apiKey.length > 4_096 || /[\r\n]/.test(apiKey))) {
      throw new Error("Invalid local model gateway credential.");
    }
  } catch {
    return {
      ok: false,
      provider: "ollama",
      model,
      reason: "invalid_configuration",
      message: "The server-side local model URL or model identifier is invalid.",
    };
  }

  const fetchImpl = options.fetch ?? globalThis.fetch;
  let response: Response;

  try {
    response = await fetchImpl(new URL(`${endpoint.toString().replace(/\/$/, "")}/api/show`), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ model, verbose: false }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    return {
      ok: false,
      provider: "ollama",
      model,
      reason: "unreachable",
      message: "The configured local model runtime could not be reached.",
    };
  }

  if (response.status === 404) {
    return {
      ok: false,
      provider: "ollama",
      model,
      reason: "model_not_found",
      message: "The configured model is not installed in the local runtime.",
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      provider: "ollama",
      model,
      reason: "unreachable",
      message: "The local model runtime rejected the capability check.",
    };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      provider: "ollama",
      model,
      reason: "invalid_response",
      message: "The local model runtime returned an invalid capability response.",
    };
  }

  if (typeof payload !== "object" || payload === null) {
    return {
      ok: false,
      provider: "ollama",
      model,
      reason: "invalid_response",
      message: "The local model runtime returned an invalid capability response.",
    };
  }

  const rawCapabilities = (payload as Record<string, unknown>).capabilities;
  if (
    !Array.isArray(rawCapabilities) ||
    !rawCapabilities.every((value) => typeof value === "string")
  ) {
    return {
      ok: false,
      provider: "ollama",
      model,
      reason: "invalid_response",
      message: "The local model runtime did not report model capabilities.",
    };
  }

  const capabilities = [...new Set(rawCapabilities as string[])].sort();
  if (!capabilities.includes("tools")) {
    return {
      ok: false,
      provider: "ollama",
      model,
      reason: "tools_not_supported",
      message: "The selected local model does not advertise tool-calling capability.",
    };
  }

  return {
    ok: true,
    provider: "ollama",
    model,
    capabilities,
    toolCallingAdvertised: true,
  };
}
