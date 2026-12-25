const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_PROMPT_BYTES = 32_000;
const MAX_BUDGET_USD = 5;
const MAX_ITERATIONS = 30;

export interface OpenHandsExecutionConfig {
  /** Must be explicitly enabled by an operator in a non-production environment. */
  enabled: boolean;
  /** Exact HTTPS Agent Server origin. No path, query, fragment, or userinfo. */
  serverUrl: string;
  /** Per-runtime session key. Never use an application or provider credential. */
  sessionApiKey: string;
  /** Agent profile is preconfigured on the isolated Agent Server. */
  agentProfileId: string;
  /** A task-specific directory inside the already isolated runtime. */
  workingDir: "/workspace";
  /** A hard per-conversation model budget enforced by Agent Server. */
  maxBudgetUsd: number;
  /** Maximum agent iterations for this task. */
  maxIterations: number;
}

export interface OpenHandsConversation {
  id: string;
  executionStatus?: string;
}

export interface OpenHandsEventPage {
  items: unknown[];
  next_page_id?: string | null;
}

export interface OpenHandsExecutionClient {
  health(signal?: AbortSignal): Promise<boolean>;
  createConversation(input: {
    agent_profile_id: string;
    workspace: { kind: "DockerExecutionWorkspace"; working_dir: "/workspace" };
    confirmation_policy: { kind: "AlwaysConfirm" };
    max_budget_per_run: number;
    max_iterations: number;
    stuck_detection: true;
    autotitle: false;
    worktree: false;
  }, signal?: AbortSignal): Promise<OpenHandsConversation>;
  sendMessage(conversationId: string, message: string, signal?: AbortSignal): Promise<void>;
  getConversation(conversationId: string, signal?: AbortSignal): Promise<OpenHandsConversation>;
  searchEvents(conversationId: string, pageId?: string, signal?: AbortSignal): Promise<OpenHandsEventPage>;
  pauseConversation(conversationId: string, signal?: AbortSignal): Promise<void>;
  archiveConversation(conversationId: string, signal?: AbortSignal): Promise<void>;
  deleteConversation(conversationId: string, signal?: AbortSignal): Promise<void>;
}

export class OpenHandsExecutionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OpenHandsExecutionError";
  }
}

function validateConfig(config: OpenHandsExecutionConfig): URL {
  if (config.enabled !== true) {
    throw new OpenHandsExecutionError("OpenHands execution is disabled until explicitly enabled by an operator.");
  }
  let url: URL;
  try {
    url = new URL(config.serverUrl);
  } catch {
    throw new OpenHandsExecutionError("The OpenHands Agent Server URL is invalid.");
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new OpenHandsExecutionError("OpenHands requires an exact HTTPS origin without credentials, path, query, or fragment.");
  }
  if (
    !config.sessionApiKey ||
    config.sessionApiKey.length < 32 ||
    config.sessionApiKey.length > 512 ||
    /[\r\n]/.test(config.sessionApiKey)
  ) {
    throw new OpenHandsExecutionError("A dedicated per-runtime OpenHands session key is required.");
  }
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(config.agentProfileId)) {
    throw new OpenHandsExecutionError("The OpenHands agent profile identifier is invalid.");
  }
  if (
    config.workingDir !== "/workspace" ||
    !Number.isFinite(config.maxBudgetUsd) ||
    config.maxBudgetUsd <= 0 ||
    config.maxBudgetUsd > MAX_BUDGET_USD ||
    !Number.isSafeInteger(config.maxIterations) ||
    config.maxIterations < 1 ||
    config.maxIterations > MAX_ITERATIONS
  ) {
    throw new OpenHandsExecutionError("The OpenHands task budget, iteration limit, or workspace is outside the approved bounds.");
  }
  return url;
}

/**
 * Server-side, task-scoped REST client for an already isolated OpenHands Agent
 * Server. This does not provision infrastructure, transfer repository files,
 * or configure a model provider. The runtime must be created by a separate
 * isolation-aware execution provider before this client is constructed.
 */
export function createOpenHandsExecutionClient(
  config: OpenHandsExecutionConfig,
  fetchImpl: typeof fetch = globalThis.fetch,
): OpenHandsExecutionClient {
  const origin = validateConfig(config).origin;

  async function request<T>(
    path: string,
    init: RequestInit = {},
    signal?: AbortSignal,
  ): Promise<T> {
    if (!path.startsWith("/api/") || path.startsWith("//") || path.includes("..")) {
      throw new OpenHandsExecutionError("The OpenHands API path is invalid.");
    }
    let response: Response;
    try {
      response = await fetchImpl(new URL(path, origin), {
        ...init,
        signal,
        redirect: "error",
        headers: {
          accept: "application/json",
          "x-session-api-key": config.sessionApiKey,
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...init.headers,
        },
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new OpenHandsExecutionError("The OpenHands Agent Server request failed.", { cause: error });
    }
    const body = await response.text();
    if (Buffer.byteLength(body, "utf8") > MAX_RESPONSE_BYTES) {
      throw new OpenHandsExecutionError("The OpenHands Agent Server response exceeded the 2 MB limit.");
    }
    if (!response.ok) {
      throw new OpenHandsExecutionError(`The OpenHands Agent Server returned HTTP ${response.status}.`);
    }
    if (!body) return undefined as T;
    try {
      return JSON.parse(body) as T;
    } catch (error) {
      throw new OpenHandsExecutionError("The OpenHands Agent Server returned invalid JSON.", { cause: error });
    }
  }

  return {
    async health(signal) {
      // Health probes are intentionally not authenticated API operations.
      const response = await fetchImpl(new URL("/health", origin), {
        method: "GET",
        signal,
        redirect: "error",
      });
      return response.ok;
    },
    async createConversation(input, signal) {
      const result = await request<{ id?: unknown; execution_status?: unknown }>(
        "/api/conversations",
        { method: "POST", body: JSON.stringify(input) },
        signal,
      );
      if (typeof result.id !== "string" || !CONVERSATION_ID.test(result.id)) {
        throw new OpenHandsExecutionError("OpenHands did not return a valid conversation identifier.");
      }
      return {
        id: result.id,
        ...(typeof result.execution_status === "string" ? { executionStatus: result.execution_status } : {}),
      };
    },
    async sendMessage(conversationId, message, signal) {
      if (!CONVERSATION_ID.test(conversationId)) {
        throw new OpenHandsExecutionError("The OpenHands conversation identifier is invalid.");
      }
      if (
        typeof message !== "string" ||
        message.trim().length === 0 ||
        Buffer.byteLength(message, "utf8") > MAX_PROMPT_BYTES
      ) {
        throw new OpenHandsExecutionError("The OpenHands task prompt is empty or exceeds the 32 KB limit.");
      }
      await request(
        `/api/conversations/${conversationId}/events`,
        {
          method: "POST",
          body: JSON.stringify({
            role: "user",
            content: [{ type: "text", text: message }],
            run: true,
          }),
        },
        signal,
      );
    },
    async getConversation(conversationId, signal) {
      if (!CONVERSATION_ID.test(conversationId)) {
        throw new OpenHandsExecutionError("The OpenHands conversation identifier is invalid.");
      }
      const result = await request<{ id?: unknown; execution_status?: unknown }>(
        `/api/conversations/${conversationId}`,
        { method: "GET" },
        signal,
      );
      if (result.id !== conversationId) {
        throw new OpenHandsExecutionError("The OpenHands conversation response did not match the requested task.");
      }
      return {
        id: conversationId,
        ...(typeof result.execution_status === "string" ? { executionStatus: result.execution_status } : {}),
      };
    },
    async searchEvents(conversationId, pageId, signal) {
      if (!CONVERSATION_ID.test(conversationId)) {
        throw new OpenHandsExecutionError("The OpenHands conversation identifier is invalid.");
      }
      const query = new URLSearchParams({ limit: "100" });
      if (pageId) {
        if (pageId.length > 256 || /[\r\n]/.test(pageId)) {
          throw new OpenHandsExecutionError("The OpenHands event cursor is invalid.");
        }
        query.set("page_id", pageId);
      }
      const result = await request<OpenHandsEventPage>(
        `/api/conversations/${conversationId}/events/search?${query.toString()}`,
        { method: "GET" },
        signal,
      );
      if (!result || !Array.isArray(result.items) || result.items.length > 100) {
        throw new OpenHandsExecutionError("The OpenHands event page is invalid.");
      }
      return result;
    },
    async pauseConversation(conversationId, signal) {
      if (!CONVERSATION_ID.test(conversationId)) {
        throw new OpenHandsExecutionError("The OpenHands conversation identifier is invalid.");
      }
      await request(
        `/api/conversations/${conversationId}/pause`,
        { method: "POST" },
        signal,
      );
    },
    async archiveConversation(conversationId, signal) {
      if (!CONVERSATION_ID.test(conversationId)) {
        throw new OpenHandsExecutionError("The OpenHands conversation identifier is invalid.");
      }
      await request(
        `/api/conversations/${conversationId}/archive`,
        { method: "POST" },
        signal,
      );
    },
    async deleteConversation(conversationId, signal) {
      if (!CONVERSATION_ID.test(conversationId)) {
        throw new OpenHandsExecutionError("The OpenHands conversation identifier is invalid.");
      }
      await request(
        `/api/conversations/${conversationId}`,
        { method: "DELETE" },
        signal,
      );
    },
  };
}

export function isOpenHandsExecutionEnabled(
  value: string | undefined = process.env.ED_OPENHANDS_EXECUTION_ENABLED,
): boolean {
  return value === "true";
}
