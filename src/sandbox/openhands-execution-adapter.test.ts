import { describe, expect, it, vi } from "vitest";
import {
  createOpenHandsExecutionClient,
  isOpenHandsExecutionEnabled,
  OpenHandsExecutionError,
} from "./openhands-execution-adapter.js";

const config = {
  enabled: true,
  serverUrl: "https://openhands-runtime.example",
  sessionApiKey: "a".repeat(48),
  agentProfileId: "engineering-director-coding",
  workingDir: "/workspace" as const,
  maxBudgetUsd: 1,
  maxIterations: 12,
};
const conversationId = "123e4567-e89b-42d3-a456-426614174000";

function response(body: unknown, status = 200): Response {
  return new Response(body === undefined || status === 204 || status === 205 || status === 304 ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("OpenHands execution adapter", () => {
  it("is disabled unless explicitly enabled", () => {
    expect(isOpenHandsExecutionEnabled(undefined)).toBe(false);
    expect(isOpenHandsExecutionEnabled("false")).toBe(false);
    expect(isOpenHandsExecutionEnabled("true")).toBe(true);
  });

  it("rejects non-HTTPS, path-bearing, or credential-bearing server URLs", () => {
    for (const serverUrl of [
      "http://openhands-runtime.example",
      "https://openhands-runtime.example/path",
      "https://user:pass@openhands-runtime.example",
      "https://openhands-runtime.example?x=1",
    ]) {
      expect(() => createOpenHandsExecutionClient({ ...config, serverUrl }, vi.fn())).toThrow(OpenHandsExecutionError);
    }
  });

  it("requires explicit runtime enablement", () => {
    expect(() => createOpenHandsExecutionClient({ ...config, enabled: false }, vi.fn())).toThrow(/disabled/);
  });

  it("requires a dedicated session key and bounded task budget", () => {
    expect(() => createOpenHandsExecutionClient({ ...config, sessionApiKey: "short" }, vi.fn())).toThrow(/session key/);
    expect(() => createOpenHandsExecutionClient({ ...config, maxBudgetUsd: 5.01 }, vi.fn())).toThrow(/budget/);
    expect(() => createOpenHandsExecutionClient({ ...config, maxIterations: 31 }, vi.fn())).toThrow(/budget/);
  });

  it("creates a conversation with a pinned workspace, confirmation policy, and hard task limits", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ id: conversationId, execution_status: "created" }, 201));
    const client = createOpenHandsExecutionClient(config, fetchMock);
    await expect(client.createConversation({
      agent_profile_id: config.agentProfileId,
      workspace: { kind: "DockerExecutionWorkspace", working_dir: "/workspace" },
      confirmation_policy: { kind: "AlwaysConfirm" },
      max_budget_per_run: 1,
      max_iterations: 12,
      stuck_detection: true,
      autotitle: false,
      worktree: false,
    })).resolves.toEqual({ id: conversationId, executionStatus: "created" });
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe("https://openhands-runtime.example/api/conversations");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("x-session-api-key")).toBe(config.sessionApiKey);
    expect(JSON.parse(String(init.body))).toMatchObject({
      workspace: { kind: "DockerExecutionWorkspace", working_dir: "/workspace" },
      confirmation_policy: { kind: "AlwaysConfirm" },
      max_budget_per_run: 1,
      max_iterations: 12,
    });
  });

  it("sends bounded user messages and never places the session key in the URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(undefined, 201));
    const client = createOpenHandsExecutionClient(config, fetchMock);
    await client.sendMessage(conversationId, "Inspect the task workspace and report a plan.");
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).not.toContain(config.sessionApiKey);
    expect(JSON.parse(String(init.body))).toEqual({
      role: "user",
      content: [{ type: "text", text: "Inspect the task workspace and report a plan." }],
      run: true,
    });
    await expect(client.sendMessage(conversationId, "x".repeat(32_001))).rejects.toThrow(/32 KB/);
  });

  it("validates conversation identity and bounds event pages", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ id: conversationId, execution_status: "finished" }))
      .mockResolvedValueOnce(response({ items: [{ id: "event-1", kind: "UnknownFutureEvent" }] }));
    const client = createOpenHandsExecutionClient(config, fetchMock);
    await expect(client.getConversation(conversationId)).resolves.toEqual({
      id: conversationId,
      executionStatus: "finished",
    });
    await expect(client.searchEvents(conversationId)).resolves.toMatchObject({ items: [{ kind: "UnknownFutureEvent" }] });
    await expect(client.getConversation("../other")).rejects.toThrow(/identifier is invalid/);
  });

  it("rejects oversized and non-JSON server responses", async () => {
    const tooLarge = vi.fn().mockResolvedValue(new Response("x".repeat(2_000_001), { status: 200 }));
    await expect(createOpenHandsExecutionClient(config, tooLarge).getConversation(conversationId)).rejects.toThrow(/2 MB/);
    const invalid = vi.fn().mockResolvedValue(new Response("not-json", { status: 200 }));
    await expect(createOpenHandsExecutionClient(config, invalid).getConversation(conversationId)).rejects.toThrow(/invalid JSON/);
  });

  it("fails closed on HTTP errors and never follows redirects", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ error: "unauthorized" }, 401));
    const client = createOpenHandsExecutionClient(config, fetchMock);
    await expect(client.getConversation(conversationId)).rejects.toThrow("HTTP 401");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "error" });
  });

  it("supports cancellation and history-preserving archival", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(undefined, 200));
    const client = createOpenHandsExecutionClient(config, fetchMock);
    await client.pauseConversation(conversationId);
    await client.archiveConversation(conversationId);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `https://openhands-runtime.example/api/conversations/${conversationId}/pause`,
    );
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      `https://openhands-runtime.example/api/conversations/${conversationId}/archive`,
    );
  });

  it("deletes only a valid task-scoped conversation", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(undefined, 204));
    const client = createOpenHandsExecutionClient(config, fetchMock);
    await expect(client.deleteConversation(conversationId)).resolves.toBeUndefined();
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `https://openhands-runtime.example/api/conversations/${conversationId}`,
    );
  });
});
