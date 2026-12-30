import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  cancelNovaChatAssignment,
  claimNovaChatAssignment,
  completeNovaChatAssignment,
  createNovaChatAssignment,
  listPendingNovaChatAssignments,
  NovaChatAssignmentStoreError,
} from "./nova-chat-assignments.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const conversationId = "30000000-0000-4000-8000-000000000003";
const turnId = "40000000-0000-4000-8000-000000000004";
const correlationId = "50000000-0000-4000-8000-000000000005";
const assignmentId = "60000000-0000-4000-8000-000000000006";
const userSubject = "verified-user";
const oauthClientId = "approved-chatgpt-client";

function contract() {
  const content = "Implement the next feature in this workspace.";
  return {
    protocolVersion: 1 as const,
    assignmentId,
    conversationId,
    turnId,
    projectId: null,
    tenantId,
    workspaceId,
    correlationId,
    idempotencyKey: "turn-1",
    laneId: "nova-chat" as const,
    transport: "interactive-handoff" as const,
    billingPolicy: "free-only" as const,
    privacyClass: "project-confidential" as const,
    userMessage: content,
    context: [],
    contextPolicy: { includeSecrets: false as const, includeUnrelatedProjects: false as const, maxContextBytes: 64_000 },
    maxResponseChars: 8_000,
    expiresAt: "2026-12-30T23:59:00.000Z",
  };
}

function dbClient(results: Array<{ rows?: unknown[]; rowCount?: number }>) {
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => {
    const next = results.shift();
    if (!next) throw new Error("Unexpected SQL query.");
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? next.rows?.length ?? 0 };
  });
  return { client: { query } as unknown as DatabaseTransactionClient, query };
}

function storedRow(status: string, extra: Record<string, unknown> = {}) {
  const requestPayload = contract();
  return {
    assignmentId,
    conversationId,
    turnId,
    correlationId,
    oauthClientId,
    requestSha256: createHash("sha256").update(JSON.stringify(requestPayload)).digest("hex"),
    requestPayload,
    status,
    expiresAt: "2026-12-30T23:59:00.000Z",
    createdAt: "2026-12-30T12:00:00.000Z",
    ...extra,
  };
}

describe("durable Nova chat assignment store", () => {
  it("creates a bounded free-only assignment", async () => {
    const row = storedRow("pending");
    const { client, query } = dbClient([{ rows: [row], rowCount: 1 }]);
    const result = await createNovaChatAssignment(client, {
      tenantId, workspaceId, conversationId, userSubject, oauthClientId,
      turnId, correlationId, idempotencyKey: "turn-1", requestPayload: contract(),
    });
    expect(result.created).toBe(true);
    expect(result.assignment.assignmentId).toBe(assignmentId);
    expect(query.mock.calls[0]?.[0]).toContain("ON CONFLICT");
    expect(query.mock.calls[0]?.[1]?.[0]).toBe(contract().assignmentId);
    expect(query.mock.calls[0]?.[1]?.[9]).toBe(row.requestSha256);
  });

  it("returns the original assignment on an identical idempotent retry", async () => {
    const row = storedRow("claimed");
    const { client } = dbClient([
      { rowCount: 0 },
      { rows: [row], rowCount: 1 },
    ]);
    const result = await createNovaChatAssignment(client, {
      tenantId, workspaceId, conversationId, userSubject, oauthClientId,
      turnId, correlationId, idempotencyKey: "turn-1", requestPayload: contract(),
    });
    expect(result.created).toBe(false);
    expect(result.assignment.status).toBe("claimed");
  });

  it("rejects a request payload whose conversation identity does not match its row scope", async () => {
    const { client, query } = dbClient([]);
    await expect(createNovaChatAssignment(client, {
      tenantId, workspaceId, conversationId, userSubject, oauthClientId,
      turnId, correlationId, idempotencyKey: "turn-1",
      requestPayload: { ...contract(), conversationId: "30000000-0000-4000-8000-000000000099" },
    })).rejects.toBeInstanceOf(NovaChatAssignmentStoreError);
    expect(query).not.toHaveBeenCalled();
  });


  it("lists only the current user's unexpired assignments for the exact OAuth client", async () => {
    const row = storedRow("pending");
    const { client, query } = dbClient([{ rows: [row], rowCount: 1 }]);
    const assignments = await listPendingNovaChatAssignments(client, {
      tenantId, workspaceId, userSubject, oauthClientId, limit: 5,
    });
    expect(assignments).toHaveLength(1);
    expect(query.mock.calls[0]?.[0]).toContain("created_by_subject = $3");
    expect(query.mock.calls[0]?.[0]).toContain("oauth_client_id = $4");
    expect(query.mock.calls[0]?.[0]).toContain("expires_at > now()");
  });

  it("atomically claims an assignment and returns a one-time claim token", async () => {
    const row = storedRow("claimed", { leaseExpiresAt: "2026-12-30T12:01:30.000Z" });
    const { client, query } = dbClient([{ rows: [row], rowCount: 1 }]);
    const result = await claimNovaChatAssignment(client, {
      tenantId, workspaceId, assignmentId, oauthClientId,
    });
    expect(result.claimToken.length).toBeGreaterThan(40);
    expect(result.assignment.status).toBe("claimed");
    expect(query.mock.calls[0]?.[0]).toContain("lease_expires_at <= now()");
    expect(query.mock.calls[0]?.[1]?.[3]).not.toBe(result.claimToken);
  });

  it("reclaims an expired lease with a fresh one-time token", async () => {
    const previousToken = "previous-one-time-token";
    const previousHash = createHash("sha256").update(previousToken).digest("hex");
    const row = storedRow("claimed", {
      claimTokenSha256: previousHash,
      leaseExpiresAt: "2020-01-01T00:00:00.000Z",
      claimedAt: "2019-12-31T23:58:00.000Z",
    });
    const { client, query } = dbClient([{ rows: [row], rowCount: 1 }]);
    const result = await claimNovaChatAssignment(client, {
      tenantId, workspaceId, assignmentId, oauthClientId,
    });
    const rotatedHash = query.mock.calls[0]?.[1]?.[3];
    expect(result.claimToken).not.toBe(previousToken);
    expect(rotatedHash).toBe(createHash("sha256").update(result.claimToken).digest("hex"));
    expect(rotatedHash).not.toBe(previousHash);
    expect(query.mock.calls[0]?.[0]).toContain("status = 'claimed' AND lease_expires_at <= now()");
  });

  it("rejects a stale claim token after an expired lease has been reclaimed", async () => {
    const currentToken = "new-current-token";
    const row = storedRow("claimed", {
      claimTokenSha256: createHash("sha256").update(currentToken).digest("hex"),
      leaseExpiresAt: "2026-12-30T23:59:00.000Z",
      claimedAt: "2026-12-30T12:00:00.000Z",
    });
    const { client, query } = dbClient([{ rows: [row], rowCount: 1 }]);
    await expect(completeNovaChatAssignment(client, {
      tenantId, workspaceId, assignmentId, oauthClientId,
      claimToken: "stale-previous-token",
      resultPayload: {},
    })).rejects.toMatchObject({ code: "lease_lost" });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("rejects a result if the claim lease expires before the completion write", async () => {
    const claimToken = "lease-expired-before-write";
    const row = storedRow("claimed", {
      claimTokenSha256: createHash("sha256").update(claimToken).digest("hex"),
      leaseExpiresAt: "2020-01-01T00:00:00.000Z",
      claimedAt: "2019-12-31T23:58:00.000Z",
    });
    const resultPayload = {
      protocolVersion: 1,
      assignmentId,
      conversationId,
      turnId,
      correlationId,
      outcome: "completed",
      assistantMessage: "A bounded result.",
      provenance: {
        provider: "chatgpt-interactive",
        model: "ChatGPT",
        transport: "interactive-handoff",
        billingPolicy: "free-only",
        executionClaim: "provider-reported",
      },
      contextReferencesUsed: [],
      limitations: [],
      completedAt: "2026-12-30T12:00:30.000Z",
    };
    const { client, query } = dbClient([
      { rows: [row], rowCount: 1 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(completeNovaChatAssignment(client, {
      tenantId, workspaceId, assignmentId, oauthClientId,
      claimToken, resultPayload,
    })).rejects.toMatchObject({ code: "lease_lost" });
    expect(query.mock.calls[1]?.[0]).toContain("lease_expires_at > now()");
  });

  it("cancels a pending or claimed assignment and invalidates its lease", async () => {
    const pending = storedRow("claimed", {
      claimTokenSha256: createHash("sha256").update("active-token").digest("hex"),
      leaseExpiresAt: "2026-12-30T23:58:00.000Z",
      claimedAt: "2026-12-30T12:00:00.000Z",
    });
    const cancelled = storedRow("cancelled", {
      claimTokenSha256: null,
      leaseExpiresAt: null,
    });
    const { client, query } = dbClient([
      { rows: [pending], rowCount: 1 },
      { rows: [cancelled], rowCount: 1 },
    ]);
    const result = await cancelNovaChatAssignment(client, {
      tenantId, workspaceId, assignmentId, userSubject,
    });
    expect(result.cancelled).toBe(true);
    expect(result.assignment.status).toBe("cancelled");
    expect(query.mock.calls[0]?.[0]).toContain("created_by_subject = $4");
    expect(query.mock.calls[1]?.[0]).toContain("claim_token_sha256 = NULL");
    expect(query.mock.calls[1]?.[0]).toContain("lease_expires_at = NULL");
  });

  it("treats repeated cancellation of an already cancelled assignment as idempotent", async () => {
    const row = storedRow("cancelled", { claimTokenSha256: null, leaseExpiresAt: null });
    const { client, query } = dbClient([{ rows: [row], rowCount: 1 }]);
    const result = await cancelNovaChatAssignment(client, {
      tenantId, workspaceId, assignmentId, userSubject,
    });
    expect(result.cancelled).toBe(false);
    expect(result.assignment.status).toBe("cancelled");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("does not cancel completed or expired assignments", async () => {
    const completed = storedRow("completed");
    const completedClient = dbClient([{ rows: [completed], rowCount: 1 }]);
    await expect(cancelNovaChatAssignment(completedClient.client, {
      tenantId, workspaceId, assignmentId, userSubject,
    })).rejects.toMatchObject({ code: "conflict" });

    const expired = storedRow("pending", { expiresAt: "2020-01-01T00:00:00.000Z" });
    const expiredClient = dbClient([{ rows: [expired], rowCount: 1 }]);
    await expect(cancelNovaChatAssignment(expiredClient.client, {
      tenantId, workspaceId, assignmentId, userSubject,
    })).rejects.toMatchObject({ code: "expired" });
  });

  it("treats an identical completed result retry as idempotent", async () => {
    const claimToken = "completed-assignment-token";
    const resultPayload = { outcome: "completed", assistantMessage: "The same durable result." };
    const claimTokenSha256 = createHash("sha256").update(claimToken, "utf8").digest("hex");
    const resultSha256 = createHash("sha256").update(JSON.stringify(resultPayload), "utf8").digest("hex");
    const row = storedRow("completed", {
      claimTokenSha256,
      resultSha256,
      resultPayload,
    });
    const { client, query } = dbClient([{ rows: [row], rowCount: 1 }]);
    const result = await completeNovaChatAssignment(client, {
      tenantId, workspaceId, assignmentId, oauthClientId, claimToken, resultPayload,
    });
    expect(result.created).toBe(false);
    expect(result.assignment.status).toBe("completed");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("rejects a replay that changes an already completed result", async () => {
    const claimToken = "completed-assignment-token";
    const originalResult = { outcome: "completed", assistantMessage: "Original result." };
    const claimTokenSha256 = createHash("sha256").update(claimToken, "utf8").digest("hex");
    const resultSha256 = createHash("sha256").update(JSON.stringify(originalResult), "utf8").digest("hex");
    const row = storedRow("completed", {
      claimTokenSha256,
      resultSha256,
      resultPayload: originalResult,
    });
    const { client, query } = dbClient([{ rows: [row], rowCount: 1 }]);
    await expect(completeNovaChatAssignment(client, {
      tenantId, workspaceId, assignmentId, oauthClientId, claimToken,
      resultPayload: { outcome: "completed", assistantMessage: "Modified replay." },
    })).rejects.toMatchObject({ code: "conflict" });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("persists a validated result only while the claim lease is current", async () => {
    const requestPayload = contract();
    const response = "Use a small, independently tested implementation slice.";
    const resultPayload = {
      protocolVersion: 1,
      assignmentId,
      conversationId,
      turnId,
      correlationId,
      outcome: "completed",
      assistantMessage: response,
      provenance: {
        provider: "chatgpt-interactive",
        model: "ChatGPT",
        transport: "interactive-handoff",
        billingPolicy: "free-only",
        executionClaim: "provider-reported",
      },
      contextReferencesUsed: [],
      limitations: [],
      completedAt: "2026-12-30T12:00:30.000Z",
    };
    const row = storedRow("claimed", {
      claimTokenSha256: createHash("sha256").update("one-time-token").digest("hex"),
      leaseExpiresAt: "2026-12-30T12:02:00.000Z",
      claimedAt: "2026-12-30T12:00:00.000Z",
    });
    const completed = storedRow("completed", {
      resultSha256: createHash("sha256").update(JSON.stringify(resultPayload)).digest("hex"),
      resultPayload,
      completedAt: "2026-12-30T12:00:30.000Z",
    });
    const { client, query } = dbClient([
      { rows: [row], rowCount: 1 },
      { rows: [completed], rowCount: 1 },
    ]);
    const result = await completeNovaChatAssignment(client, {
      tenantId, workspaceId, assignmentId, oauthClientId,
      claimToken: "one-time-token", resultPayload,
    });
    expect(result.created).toBe(true);
    expect(result.assignment.status).toBe("completed");
    expect(query.mock.calls[1]?.[0]).toContain("lease_expires_at > now()");
    expect(query.mock.calls[1]?.[0]).toContain("claim_token_sha256 = $6");
  });
});
