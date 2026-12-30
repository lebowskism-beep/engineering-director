import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  listExternalAgentGrants: vi.fn(),
  appendChatMessage: vi.fn(),
  createNovaChatAssignment: vi.fn(),
  cancelNovaChatAssignment: vi.fn(),
  cancelNovaChatAssignment: vi.fn(),
  workspaceRepositoryUrl: "https://github.com/example/apprentice",
}));

vi.mock("../../../../src/auth/neon-managed-auth.js", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError: class WorkspaceAccessError extends Error {},
}));
vi.mock("../../../../src/db/external-agent-grants.js", () => ({
  listExternalAgentGrants: mocks.listExternalAgentGrants,
}));
vi.mock("../../../../src/db/chat-conversations.js", () => ({
  appendChatMessage: mocks.appendChatMessage,
}));
vi.mock("../../../../src/db/nova-chat-assignments.js", () => ({
  createNovaChatAssignment: mocks.createNovaChatAssignment,
  cancelNovaChatAssignment: mocks.cancelNovaChatAssignment,
}));

import { DELETE, POST } from "./route.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const conversationId = "30000000-0000-4000-8000-000000000003";
const turnId = "40000000-0000-4000-8000-000000000004";
const assignmentId = "50000000-0000-4000-8000-000000000005";
const correlationId = "60000000-0000-4000-8000-000000000006";
const userSubject = "verified-user";

function request(body: Record<string, unknown>) {
  return new Request("https://apprentice.example/api/chat/handoff", {
    method: "POST",
    headers: {
      authorization: "Bearer verified-session",
      "content-type": "application/json",
      "x-engineering-director-tenant": tenantId,
      "x-engineering-director-workspace": workspaceId,
    },
    body: JSON.stringify(body),
  });
}

function deleteRequest(assignmentIdValue = assignmentId, authorization = "Bearer verified-session") {
  const url = new URL("https://apprentice.example/api/chat/handoff");
  if (assignmentIdValue) url.searchParams.set("assignmentId", assignmentIdValue);
  return new Request(url, {
    method: "DELETE",
    headers: {
      authorization,
      "x-engineering-director-tenant": tenantId,
      "x-engineering-director-workspace": workspaceId,
    },
  });
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    assignmentId,
    correlationId,
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    conversationId,
    turnId,
    idempotencyKey: "nova-turn-1",
    userMessage: "Help me plan the next implementation step.",
    ...overrides,
  };
}

describe("authenticated Nova chat handoff creation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workspaceRepositoryUrl = "https://github.com/example/apprentice";
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.listExternalAgentGrants.mockResolvedValue([{
      grantId: "70000000-0000-4000-8000-000000000007",
      oauthClientId: "approved-chatgpt-client",
      capabilities: ["nova.chat"],
      expiresAt: Date.now() + 60_000,
      revokedAt: null,
    }]);
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown, access: unknown) => Promise<unknown>) => {
        const query = vi.fn(async (sql: string) => sql.includes("app.workspaces")
          ? { rows: [{ repositoryUrl: mocks.workspaceRepositoryUrl }], rowCount: 1 }
          : sql.includes("app.agent_orchestrations")
            ? { rows: [{ id: "80000000-0000-4000-8000-000000000008", projectName: "Apprentice", objective: "Build the trusted project-to-product workflow. api_key=example-secret-value", status: "running" }], rowCount: 1 }
            : { rows: [], rowCount: 0 });
        return work({ query }, { tenantId, workspaceId, userSubject, role: "owner", status: "active" });
      },
    );
    mocks.appendChatMessage.mockResolvedValue({ created: true });
    mocks.createNovaChatAssignment.mockResolvedValue({
      created: true,
      assignment: {
        assignmentId,
        status: "pending",
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      },
    });
    mocks.cancelNovaChatAssignment.mockResolvedValue({
      cancelled: true,
      assignment: { assignmentId, conversationId, turnId, status: "cancelled" },
    });
  });

  it("cancels an owned pending assignment and appends a durable cancellation status", async () => {
    mocks.cancelNovaChatAssignment.mockResolvedValue({
      assignment: { assignmentId, status: "cancelled", conversationId, turnId },
      cancelled: true,
    });
    const response = await DELETE(new Request(
      `https://apprentice.example/api/chat/handoff?assignmentId=${assignmentId}`,
      {
        method: "DELETE",
        headers: {
          authorization: "Bearer verified-session",
          "x-engineering-director-tenant": tenantId,
          "x-engineering-director-workspace": workspaceId,
        },
      },
    ));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ assignmentId, status: "cancelled", cancelled: true });
    expect(mocks.cancelNovaChatAssignment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tenantId, workspaceId, assignmentId, userSubject }),
    );
    expect(mocks.appendChatMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId, workspaceId, conversationId, userSubject, turnId,
        role: "assistant",
        content: "You cancelled this Nova handoff.",
        idempotencyKey: `nova-cancel:${assignmentId}`,
        provenance: expect.objectContaining({ outcome: "cancelled", assignmentId }),
      }),
    );
  });

  it("does not append a second cancellation message for an already cancelled assignment", async () => {
    mocks.cancelNovaChatAssignment.mockResolvedValue({
      assignment: { assignmentId, status: "cancelled", conversationId, turnId },
      cancelled: false,
    });
    const response = await DELETE(new Request(
      `https://apprentice.example/api/chat/handoff?assignmentId=${assignmentId}`,
      {
        method: "DELETE",
        headers: {
          authorization: "Bearer verified-session",
          "x-engineering-director-tenant": tenantId,
          "x-engineering-director-workspace": workspaceId,
        },
      },
    ));
    expect(response.status).toBe(200);
    expect(mocks.appendChatMessage).not.toHaveBeenCalled();
  });

  it("cancels an owned pending assignment and appends a durable cancellation status", async () => {
    const response = await DELETE(deleteRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ assignmentId, status: "cancelled", cancelled: true });
    expect(mocks.cancelNovaChatAssignment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tenantId, workspaceId, assignmentId, userSubject }),
    );
    expect(mocks.appendChatMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId, workspaceId, conversationId, userSubject, turnId,
        role: "assistant",
        content: "You cancelled this Nova handoff.",
        idempotencyKey: `nova-cancel:${assignmentId}`,
        provenance: expect.objectContaining({ outcome: "cancelled", assignmentId }),
      }),
    );
  });

  it("does not append another cancellation status for an already cancelled assignment", async () => {
    mocks.cancelNovaChatAssignment.mockResolvedValue({
      cancelled: false,
      assignment: { assignmentId, conversationId, turnId, status: "cancelled" },
    });
    const response = await DELETE(deleteRequest());
    expect(response.status).toBe(200);
    expect(mocks.appendChatMessage).not.toHaveBeenCalled();
  });

  it("rejects OAuth clients from cancelling first-party user handoffs", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject, oauthClientId: "approved-chatgpt-client" });
    const response = await DELETE(deleteRequest());
    expect(response.status).toBe(403);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
    expect(mocks.cancelNovaChatAssignment).not.toHaveBeenCalled();
  });

  it("requires a valid assignment ID for cancellation", async () => {
    const response = await DELETE(deleteRequest("not-a-uuid"));
    expect(response.status).toBe(400);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("persists the user message and creates a free-only assignment atomically", async () => {
    const response = await POST(request(payload()));
    expect(response.status).toBe(201);
    expect(mocks.appendChatMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId, workspaceId, conversationId, userSubject, turnId,
        role: "user",
        content: "Help me plan the next implementation step.",
        idempotencyKey: "nova-user:nova-turn-1",
      }),
    );
    expect(mocks.createNovaChatAssignment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId, workspaceId, conversationId, userSubject,
        oauthClientId: "approved-chatgpt-client",
        turnId, correlationId, idempotencyKey: "nova-turn-1",
        requestPayload: expect.objectContaining({
          workspaceId,
          context: expect.arrayContaining([
            expect.objectContaining({
              kind: "project-brief",
              referenceId: `workspace:${workspaceId}`,
              content: "Workspace repository: https://github.com/example/apprentice",
            }),
            expect.objectContaining({
              kind: "task-summary",
              referenceId: "project-run:80000000-0000-4000-8000-000000000008",
              content: "Recent project: Apprentice. Objective: Build the trusted project-to-product workflow. api_key=[REDACTED] Status: running.",
            }),
          ]),
        }),
      }),
    );
    const body = await response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      assignmentId,
      status: "pending",
      transport: "interactive-handoff",
      billingPolicy: "free-only",
    });
  });


  it("redacts credential-like values from the user message before persistence and handoff", async () => {
    const response = await POST(request(payload({
      userMessage: "Connect with api_key=example-secret-value and Bearer example-token-value",
    })));
    expect(response.status).toBe(201);
    const safeMessage = "Connect with api_key=[REDACTED] and Bearer [REDACTED]";
    expect(mocks.appendChatMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ content: safeMessage }),
    );
    expect(mocks.createNovaChatAssignment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        requestPayload: expect.objectContaining({ userMessage: safeMessage }),
      }),
    );
  });

  it("strips URL credentials, query parameters, and fragments from Nova project context", async () => {
    mocks.workspaceRepositoryUrl = "https://user:secret@github.com/example/apprentice?access_token=private#fragment";
    const response = await POST(request(payload()));
    expect(response.status).toBe(201);
    expect(mocks.createNovaChatAssignment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        requestPayload: expect.objectContaining({
          context: expect.arrayContaining([
            expect.objectContaining({
              content: "Workspace repository: https://github.com/example/apprentice",
            }),
          ]),
        }),
      }),
    );
  });

  it("rejects OAuth clients from creating first-party user handoffs", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject, oauthClientId: "approved-chatgpt-client" });
    const response = await POST(request(payload()));
    expect(response.status).toBe(403);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
    expect(mocks.appendChatMessage).not.toHaveBeenCalled();
  });

  it("requires an active user-approved nova.chat grant before writing a turn", async () => {
    mocks.listExternalAgentGrants.mockResolvedValue([]);
    const response = await POST(request(payload()));
    expect(response.status).toBe(409);
    expect(mocks.appendChatMessage).not.toHaveBeenCalled();
    expect(mocks.createNovaChatAssignment).not.toHaveBeenCalled();
  });

  it("rejects ambiguous active Nova grants for different OAuth clients before writing a turn", async () => {
    mocks.listExternalAgentGrants.mockResolvedValue([
      {
        grantId: "70000000-0000-4000-8000-000000000007",
        oauthClientId: "approved-chatgpt-client",
        capabilities: ["nova.chat"],
        expiresAt: Date.now() + 60_000,
        revokedAt: null,
      },
      {
        grantId: "70000000-0000-4000-8000-000000000008",
        oauthClientId: "another-approved-client",
        capabilities: ["nova.chat"],
        expiresAt: Date.now() + 60_000,
        revokedAt: null,
      },
    ]);
    const response = await POST(request(payload()));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("More than one OAuth client"),
    });
    expect(mocks.appendChatMessage).not.toHaveBeenCalled();
    expect(mocks.createNovaChatAssignment).not.toHaveBeenCalled();
  });

  it("rejects expired handoff assignments before opening a database transaction", async () => {
    const response = await POST(request(payload({
      expiresAt: "2020-01-01T00:00:00.000Z",
    })));
    expect(response.status).toBe(400);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("rejects unknown request fields rather than accepting client-supplied execution metadata", async () => {
    const response = await POST(request(payload({ providerApiKey: "must-not-be-accepted" })));
    expect(response.status).toBe(400);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });
});
