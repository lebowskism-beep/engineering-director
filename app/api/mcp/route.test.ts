import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  hasActiveExternalAgentGrant: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  createDurableOrchestrationStore: vi.fn(),
  listProjectArtifacts: vi.fn(),
  query: vi.fn(),
  ExternalAgentGrantRequiredError: class ExternalAgentGrantRequiredError extends Error {},
  WorkspaceAccessError: class WorkspaceAccessError extends Error {},
}));

vi.mock("../../../src/auth/neon-managed-auth.js", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../src/db/external-agent-grants.js", () => ({
  hasActiveExternalAgentGrant: mocks.hasActiveExternalAgentGrant,
}));
vi.mock("../../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError: mocks.WorkspaceAccessError,
}));
vi.mock("../../../src/orchestration/durable-orchestration-store.js", () => ({
  createDurableOrchestrationStore: mocks.createDurableOrchestrationStore,
}));
vi.mock("../../../src/db/project-artifacts.js", () => ({
  listProjectArtifacts: mocks.listProjectArtifacts,
}));

import { POST } from "./route.js";

const origin = "https://apprentice.example";
const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const orchestrationId = "30000000-0000-4000-8000-000000000003";
const userSubject = "verified-user-subject";
const oauthClientId = "approved-nova-client";
const projectSummary = {
  id: orchestrationId,
  projectName: "Apprentice MCP bridge",
  objective: "Expose scoped read-only project context",
  status: "running",
  taskCounts: { queued: 1, running: 1, succeeded: 2 },
  createdAt: "2026-12-30T10:00:00.000Z",
  updatedAt: "2026-12-30T10:05:00.000Z",
  startedAt: "2026-12-30T10:01:00.000Z",
  completedAt: null,
};

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer verified-oauth-token",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-engineering-director-tenant": tenantId,
      "x-engineering-director-workspace": workspaceId,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function rpc(method: string, params: Record<string, unknown> = {}, id = 1) {
  return { jsonrpc: "2.0", id, method, params };
}

async function parseMcpResponse(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const newline = String.fromCharCode(10);
    const data = text.split(newline)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join(newline);
    return JSON.parse(data) as Record<string, unknown>;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const response = await POST(request(rpc("tools/call", { name, arguments: args })));
  return { response, body: await parseMcpResponse(response) };
}

describe("authenticated read-only Apprentice MCP endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject, oauthClientId, oauthScopes: [] });
    mocks.hasActiveExternalAgentGrant.mockResolvedValue(true);
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown, access: unknown) => Promise<unknown>) =>
        work({ query: mocks.query }, { tenantId, workspaceId, userSubject, role: "viewer", status: "active" }),
    );
    mocks.createDurableOrchestrationStore.mockImplementation((runTransaction: (work: (client: unknown) => Promise<unknown>) => Promise<unknown>) => ({
      listProjectRuns: async () => runTransaction(async () => [projectSummary]),
    }));
    mocks.listProjectArtifacts.mockResolvedValue([]);
    mocks.query.mockReset();
  });

  it("completes MCP initialize with the SDK's negotiated protocol response", async () => {
    const response = await POST(request(rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "nova-test", version: "1.0.0" },
    })));
    expect(response.status).toBe(200);
    const body = await parseMcpResponse(response) as {
      result?: { protocolVersion?: string; serverInfo?: { name?: string }; capabilities?: unknown };
    };
    expect(body.result?.protocolVersion).toBe("2025-03-26");
    expect(body.result?.serverInfo?.name).toBe("apprentice");
    expect(body.result?.capabilities).toBeDefined();
  });

  it("answers MCP ping without requiring a project capability", async () => {
    const response = await POST(request(rpc("ping")));
    expect(response.status).toBe(200);
    expect(await parseMcpResponse(response)).toMatchObject({ jsonrpc: "2.0", id: 1, result: {} });
    expect(mocks.hasActiveExternalAgentGrant).not.toHaveBeenCalled();
  });

  it("rejects a bearer token that the Neon verifier does not authenticate", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    const response = await POST(request(rpc("tools/list")));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("oauth-protected-resource");
  });

  it("advertises only the three bounded read-only tools", async () => {
    const response = await POST(request(rpc("tools/list")));
    expect(response.status).toBe(200);
    const body = await parseMcpResponse(response) as { result?: { tools?: Array<{ name: string }> } };
    expect(body.result?.tools?.map((tool) => tool.name).sort()).toEqual([
      "list_project_artifacts",
      "list_project_runs",
      "read_task_activity",
    ]);
  });

  it("lists runs only after an in-transaction project.read grant check", async () => {
    const { response, body } = await callTool("list_project_runs", { limit: 5 });
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      result: {
        content: [{ type: "text" }],
      },
    });
    const result = JSON.parse(String((body.result as { content: Array<{ text: string }> }).content[0]!.text));
    expect(result.projects).toEqual([projectSummary]);
    expect(mocks.hasActiveExternalAgentGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tenantId, workspaceId, actorSubject: userSubject, oauthClientId, capability: "project.read" }),
    );
  });

  it("reads task activity under the narrower task.read capability", async () => {
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: orchestrationId }] })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{
          id: "101",
          taskId: "40000000-0000-4000-8000-000000000004",
          eventType: "task.status_changed",
          actorKind: "worker",
          fromStatus: "queued",
          toStatus: "running",
          summary: "Task started",
          details: { worker: "test-worker" },
          occurredAt: "2026-12-30T10:02:00.000Z",
        }],
      });
    const { response, body } = await callTool("read_task_activity", { orchestrationId });
    expect(response.status).toBe(200);
    expect(mocks.hasActiveExternalAgentGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ capability: "task.read" }),
    );
    const result = JSON.parse(String((body.result as { content: Array<{ text: string }> }).content[0]!.text));
    expect(result.events).toHaveLength(1);
    expect(result.events[0].summary).toBe("Task started");
  });

  it("lists artifact metadata without exposing storage keys or bytes", async () => {
    mocks.listProjectArtifacts.mockResolvedValue([{
      artifactId: "50000000-0000-4000-8000-000000000005",
      artifactName: "Android build",
      version: 1,
      filename: "app.apk",
      mediaType: "application/vnd.android.package-archive",
      byteSize: 1234,
      sha256: "a".repeat(64),
      sourceCommit: "abc123",
      sourceSnapshotSha256: null,
      producingLane: "local-worker",
      validation: [],
      acceptanceStatus: "pending",
      acceptanceNote: null,
      acceptedAt: null,
      createdAt: "2026-12-30T10:03:00.000Z",
      objectKey: "private/internal/storage/key",
      body: Buffer.from("secret"),
    }]);
    const { response, body } = await callTool("list_project_artifacts", { orchestrationId });
    expect(response.status).toBe(200);
    expect(mocks.hasActiveExternalAgentGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ capability: "artifact.read" }),
    );
    const text = String((body.result as { content: Array<{ text: string }> }).content[0]!.text);
    expect(text).toContain("app.apk");
    expect(text).not.toContain("private/internal/storage/key");
    expect(text).not.toContain("secret");
  });

  it("denies a tool when its exact capability has not been granted", async () => {
    mocks.hasActiveExternalAgentGrant.mockResolvedValue(false);
    const { response, body } = await callTool("list_project_artifacts", { orchestrationId });
    expect(response.status).toBe(200);
    expect((body.result as { isError?: boolean }).isError).toBe(true);
    expect(JSON.stringify(body)).toContain("does not have the required user-approved workspace capability");
    expect(mocks.listProjectArtifacts).not.toHaveBeenCalled();
  });

  it("returns the protected-resource discovery pointer in the bearer challenge", async () => {
    const response = await POST(request(rpc("tools/list"), { authorization: "" }));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      "https://apprentice.example/.well-known/oauth-protected-resource/api/mcp",
    );
  });

  it("rejects first-party session tokens because this endpoint is OAuth-client-only", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    const response = await POST(request(rpc("tools/list")));
    expect(response.status).toBe(403);
  });

  it("rejects a foreign Origin and invalid workspace selection before MCP dispatch", async () => {
    const foreignOrigin = await POST(request(rpc("tools/list"), { origin: "https://attacker.example" }));
    expect(foreignOrigin.status).toBe(403);
    const invalidWorkspace = await POST(request(rpc("tools/list"), {
      "x-engineering-director-workspace": "not-a-uuid",
    }));
    expect(invalidWorkspace.status).toBe(400);
  });

  it("bounds request bodies before handing them to the SDK", async () => {
    const response = await POST(request("x".repeat(64_001)));
    expect(response.status).toBe(413);
  });
});
