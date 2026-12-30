import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "./transaction.js";
import { appendChatMessage, ChatConversationError, createChatConversation } from "./chat-conversations.js";

const tenantId = "50000000-0000-4000-8000-000000000005";
const workspaceId = "60000000-0000-4000-8000-000000000006";
const conversationId = "20000000-0000-4000-8000-000000000002";
const turnId = "30000000-0000-4000-8000-000000000003";

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "10000000-0000-4000-8000-000000000001",
    conversationId,
    sequence: 1,
    turnId,
    role: "user",
    content: "Hello Apprentice",
    idempotencyKey: "client-turn-1",
    provenance: {},
    createdAt: "2026-12-30T00:00:00.000Z",
    ...overrides,
  };
}

function clientFor(
  handler: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>,
) {
  const query = vi.fn(handler);
  return { client: { query, release: () => undefined } as DatabaseTransactionClient, query };
}

describe("durable chat persistence", () => {
  it("creates a conversation using the caller-provided tenant and workspace scope", async () => {
    const id = conversationId;
    const { client, query } = clientFor(async () => ({
      rowCount: 1,
      rows: [{
        id, tenantId, workspaceId, createdBySubject: "user-1", title: "Build plan",
        status: "active", nextSequence: 1, createdAt: "2026-12-30T00:00:00.000Z",
        updatedAt: "2026-12-30T00:00:00.000Z",
      }],
    }));
    const result = await createChatConversation(client, {
      id, tenantId, workspaceId, userSubject: "user-1", title: "Build plan",
    });
    expect(result.id).toBe(id);
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0]?.[1]).toEqual([id, tenantId, workspaceId, "user-1", "Build plan"]);
  });

  it("serializes message sequence allocation and returns the inserted record", async () => {
    let call = 0;
    const { client, query } = clientFor(async () => {
      call += 1;
      if (call === 1) return { rows: [{ id: conversationId }], rowCount: 1 };
      if (call === 2) return { rows: [], rowCount: 0 };
      if (call === 3) return { rows: [{ sequence: 1 }], rowCount: 1 };
      return { rows: [messageRow()], rowCount: 1 };
    });
    const result = await appendChatMessage(client, {
      tenantId, workspaceId, conversationId, userSubject: "user-1", turnId,
      role: "user", content: "Hello Apprentice", idempotencyKey: "client-turn-1",
    });
    expect(result.created).toBe(true);
    expect(result.message.sequence).toBe(1);
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[0]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[2]?.[0]).toContain("next_sequence = next_sequence + 1");
  });

  it("returns the original message for a matching idempotent retry", async () => {
    let call = 0;
    const { client, query } = clientFor(async () => {
      call += 1;
      if (call === 1) return { rows: [{ id: conversationId }], rowCount: 1 };
      return { rows: [messageRow()], rowCount: 1 };
    });
    const result = await appendChatMessage(client, {
      tenantId, workspaceId, conversationId, userSubject: "user-1", turnId,
      role: "user", content: "Hello Apprentice", idempotencyKey: "client-turn-1",
    });
    expect(result.created).toBe(false);
    expect(result.message.id).toBe(messageRow().id);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("rejects reuse of an idempotency key for different content", async () => {
    let call = 0;
    const { client, query } = clientFor(async () => {
      call += 1;
      if (call === 1) return { rows: [{ id: conversationId }], rowCount: 1 };
      return { rows: [messageRow()], rowCount: 1 };
    });
    await expect(appendChatMessage(client, {
      tenantId, workspaceId, conversationId, userSubject: "user-1", turnId,
      role: "user", content: "Different payload", idempotencyKey: "client-turn-1",
    })).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("does not query the database for invalid identifiers or oversized messages", async () => {
    const { client, query } = clientFor(async () => ({ rows: [], rowCount: 0 }));
    await expect(appendChatMessage(client, {
      tenantId: "not-a-uuid", workspaceId, conversationId, userSubject: "user-1",
      turnId, role: "user", content: "Hello", idempotencyKey: "key",
    })).rejects.toBeInstanceOf(ChatConversationError);
    await expect(appendChatMessage(client, {
      tenantId, workspaceId, conversationId, userSubject: "user-1",
      turnId, role: "user", content: "x".repeat(24_001), idempotencyKey: "key",
    })).rejects.toBeInstanceOf(ChatConversationError);
    expect(query).not.toHaveBeenCalled();
  });
});
