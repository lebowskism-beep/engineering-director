import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuthenticate, mockWorkspaceTransaction, mockQuery } = vi.hoisted(() => ({
  mockAuthenticate: vi.fn(),
  mockWorkspaceTransaction: vi.fn(),
  mockQuery: vi.fn(),
}));

vi.mock("../../../../../../../src/auth/neon-managed-auth.js", () => ({
  authenticateNeonUser: mockAuthenticate,
}));
vi.mock("../../../../../../../src/db/workspace-transaction.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../../src/db/workspace-transaction.js")>();
  return { ...actual, withAuthenticatedWorkspaceTransaction: mockWorkspaceTransaction };
});

import { GET, POST } from "./route.js";

const tenantId = "14000000-0000-4000-8000-000000000041";
const workspaceId = "24000000-0000-4000-8000-000000000041";
const runtimeId = "44000000-0000-4000-8000-000000000041";
const grantId = "64000000-0000-4000-8000-000000000041";
const taskId = "74000000-0000-4000-8000-000000000041";
const correlationId = "84000000-0000-4000-8000-000000000041";
const messageId = "94000000-0000-4000-8000-000000000041";
const deliveryId = "a4000000-0000-4000-8000-000000000041";
const idempotencyKey = "b4000000-0000-4000-8000-000000000041";

const context = { params: Promise.resolve({ workspaceId, runtimeId }) };

function postRequest(body: unknown): Request {
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer test-token" },
    body: JSON.stringify(body),
  });
}

describe("Axiom operator task route", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ userSubject: "verified-owner" });
    mockQuery.mockReset().mockResolvedValue({
      rows: [{
        messageId, deliveryId, taskId, correlationId,
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        created: true, replayed: false,
      }],
    });
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("queues a bounded task for the exact paired runtime and grant", async () => {
    const response = await POST(postRequest({ grantId, prompt: "Summarize the runtime.", idempotencyKey }), context);
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      accepted: true, taskId, correlationId, messageId, deliveryId, created: true, replayed: false,
    });
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_enqueue_task");
    expect(mockQuery.mock.calls[0]?.[1]?.slice(0, 4)).toEqual([tenantId, workspaceId, runtimeId, grantId]);
    expect(mockQuery.mock.calls[0]?.[1]?.[6]).toBe(idempotencyKey);
    expect(mockQuery.mock.calls[0]?.[1]?.[8]).toMatchObject({ messageType: "task_request", taskId, correlationId });
  });

  it("denies non-admin workspace members before enqueue", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await POST(postRequest({ grantId, prompt: "Run task." }), context);
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects malformed or oversized task requests before authentication", async () => {
    const response = await POST(postRequest({ grantId, prompt: "x".repeat(6_001) }), context);
    expect(response.status).toBe(400);
    expect(mockAuthenticate).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects external OAuth clients", async () => {
    mockAuthenticate.mockResolvedValueOnce({ userSubject: "owner", oauthClientId: "external-client" });
    const response = await POST(postRequest({ grantId, prompt: "Run task." }), context);
    expect(response.status).toBe(403);
    expect(mockWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("returns a pending task status to an authorized workspace owner", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ taskId, correlationId, status: "pending" }] });
    const response = await GET(new Request(
      `https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/tasks?taskId=${taskId}`,
      { method: "GET", headers: { authorization: "Bearer test-token" } },
    ), context);
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({ task: { taskId, correlationId, status: "pending" } });
  });
});
