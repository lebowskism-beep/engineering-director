import { randomUUID } from "node:crypto";
import type { DatabaseTransactionClient } from "./transaction.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ChatConversation {
  id: string;
  tenantId: string;
  workspaceId: string;
  createdBySubject: string;
  title: string;
  status: "active" | "archived";
  nextSequence: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  sequence: number;
  turnId: string;
  role: "user" | "assistant" | "system";
  content: string;
  idempotencyKey: string | null;
  provenance: Record<string, unknown>;
  createdAt: string;
}

export class ChatConversationError extends Error {
  constructor(readonly code: "invalid_input" | "not_found" | "idempotency_conflict" | "inactive") {
    super(code);
    this.name = "ChatConversationError";
  }
}

function requireUuid(value: string, field: string): void {
  if (!UUID_PATTERN.test(value)) throw new ChatConversationError("invalid_input");
  void field;
}

function requireText(value: string, max: number): void {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max ||
      /\u0000/.test(value)) {
    throw new ChatConversationError("invalid_input");
  }
}

function conversationFromRow(row: Record<string, unknown>): ChatConversation {
  if (
    typeof row.id !== "string" || typeof row.tenantId !== "string" ||
    typeof row.workspaceId !== "string" || typeof row.createdBySubject !== "string" ||
    typeof row.title !== "string" || !["active", "archived"].includes(String(row.status)) ||
    typeof row.nextSequence !== "number" || typeof row.createdAt !== "string" ||
    typeof row.updatedAt !== "string"
  ) throw new Error("Stored chat conversation failed validation.");
  return row as unknown as ChatConversation;
}

function messageFromRow(row: Record<string, unknown>): ChatMessage {
  if (
    typeof row.id !== "string" || typeof row.conversationId !== "string" ||
    typeof row.sequence !== "number" || typeof row.turnId !== "string" ||
    !["user", "assistant", "system"].includes(String(row.role)) ||
    typeof row.content !== "string" ||
    !(row.idempotencyKey === null || typeof row.idempotencyKey === "string") ||
    typeof row.provenance !== "object" || row.provenance === null || Array.isArray(row.provenance) ||
    typeof row.createdAt !== "string"
  ) throw new Error("Stored chat message failed validation.");
  return row as unknown as ChatMessage;
}

export async function createChatConversation(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    userSubject: string;
    title?: string;
    id?: string;
  },
): Promise<ChatConversation> {
  requireUuid(input.tenantId, "tenantId");
  requireUuid(input.workspaceId, "workspaceId");
  requireText(input.userSubject, 255);
  const title = input.title ?? "New conversation";
  requireText(title, 200);
  const id = input.id ?? randomUUID();
  requireUuid(id, "id");

  const result = await client.query(
    `INSERT INTO app.chat_conversations
       (id, tenant_id, workspace_id, created_by_subject, title)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)
     RETURNING id::text AS id, tenant_id::text AS "tenantId",
       workspace_id::text AS "workspaceId",
       created_by_subject AS "createdBySubject", title, status,
       next_sequence::int AS "nextSequence",
       created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
    [id, input.tenantId, input.workspaceId, input.userSubject, title],
  );
  if (result.rowCount !== 1) throw new Error("Chat conversation insert did not return one row.");
  return conversationFromRow(result.rows[0] as Record<string, unknown>);
}

export async function listChatConversations(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; userSubject: string; limit?: number },
): Promise<ChatConversation[]> {
  requireUuid(input.tenantId, "tenantId");
  requireUuid(input.workspaceId, "workspaceId");
  requireText(input.userSubject, 255);
  const limit = input.limit ?? 30;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new ChatConversationError("invalid_input");
  }
  const result = await client.query(
    `SELECT id::text AS id, tenant_id::text AS "tenantId",
       workspace_id::text AS "workspaceId",
       created_by_subject AS "createdBySubject", title, status,
       next_sequence::int AS "nextSequence",
       created_at::text AS "createdAt", updated_at::text AS "updatedAt"
     FROM app.chat_conversations
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND created_by_subject = $3
     ORDER BY updated_at DESC, id DESC
     LIMIT $4`,
    [input.tenantId, input.workspaceId, input.userSubject, limit],
  );
  return result.rows.map((row) => conversationFromRow(row as Record<string, unknown>));
}

export async function listChatMessages(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; conversationId: string; userSubject: string; limit?: number },
): Promise<ChatMessage[]> {
  requireUuid(input.tenantId, "tenantId");
  requireUuid(input.workspaceId, "workspaceId");
  requireUuid(input.conversationId, "conversationId");
  requireText(input.userSubject, 255);
  const limit = input.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new ChatConversationError("invalid_input");
  }
  const result = await client.query(
    `SELECT message.id::text AS id, message.conversation_id::text AS "conversationId",
       message.sequence::int AS sequence, message.turn_id::text AS "turnId",
       message.role, message.content, message.idempotency_key AS "idempotencyKey",
       message.provenance, message.created_at::text AS "createdAt"
     FROM app.chat_messages AS message
     INNER JOIN app.chat_conversations AS conversation
       ON conversation.tenant_id = message.tenant_id
       AND conversation.workspace_id = message.workspace_id
       AND conversation.id = message.conversation_id
     WHERE message.tenant_id = $1::uuid AND message.workspace_id = $2::uuid
       AND message.conversation_id = $3::uuid
       AND conversation.created_by_subject = $4
     ORDER BY message.sequence DESC
     LIMIT $5`,
    [input.tenantId, input.workspaceId, input.conversationId, input.userSubject, limit],
  );
  return result.rows
    .map((row) => messageFromRow(row as Record<string, unknown>))
    .reverse();
}

/**
 * Append is intended to run inside withAuthenticatedWorkspaceTransaction.
 * The conversation row lock serializes sequence allocation; the idempotency
 * key makes client retries safe without duplicating a user turn.
 */
export async function appendChatMessage(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    conversationId: string;
    userSubject: string;
    turnId: string;
    role: ChatMessage["role"];
    content: string;
    idempotencyKey?: string | null;
    provenance?: Record<string, unknown>;
  },
): Promise<{ message: ChatMessage; created: boolean }> {
  requireUuid(input.tenantId, "tenantId");
  requireUuid(input.workspaceId, "workspaceId");
  requireUuid(input.conversationId, "conversationId");
  requireText(input.userSubject, 255);
  requireUuid(input.turnId, "turnId");
  requireText(input.content, 24_000);
  if (!["user", "assistant", "system"].includes(input.role)) {
    throw new ChatConversationError("invalid_input");
  }
  const key = input.idempotencyKey ?? null;
  if (key !== null) requireText(key, 200);
  const provenance = input.provenance ?? {};
  if (typeof provenance !== "object" || Array.isArray(provenance) || provenance === null ||
      Buffer.byteLength(JSON.stringify(provenance), "utf8") > 8_000) {
    throw new ChatConversationError("invalid_input");
  }

  const conversationResult = await client.query(
    `SELECT id FROM app.chat_conversations
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND id = $3::uuid AND created_by_subject = $4 AND status = 'active'
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, input.conversationId, input.userSubject],
  );
  if (conversationResult.rowCount !== 1) throw new ChatConversationError("not_found");

  if (key !== null) {
    const existing = await client.query(
      `SELECT id::text AS id, conversation_id::text AS "conversationId",
         sequence::int AS sequence, turn_id::text AS "turnId", role, content,
         idempotency_key AS "idempotencyKey", provenance,
         created_at::text AS "createdAt"
       FROM app.chat_messages
       WHERE tenant_id = $1::uuid AND conversation_id = $2::uuid
         AND idempotency_key = $3`,
      [input.tenantId, input.conversationId, key],
    );
    if (existing.rowCount === 1) {
      const message = messageFromRow(existing.rows[0] as Record<string, unknown>);
      if (message.content !== input.content || message.role !== input.role || message.turnId !== input.turnId) {
        throw new ChatConversationError("idempotency_conflict");
      }
      return { message, created: false };
    }
  }

  const sequenceResult = await client.query(
    `UPDATE app.chat_conversations
     SET next_sequence = next_sequence + 1, updated_at = now()
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
     RETURNING (next_sequence - 1)::int AS sequence`,
    [input.tenantId, input.workspaceId, input.conversationId],
  );
  if (sequenceResult.rowCount !== 1) throw new ChatConversationError("not_found");
  const sequence = (sequenceResult.rows[0] as { sequence?: unknown }).sequence;
  if (typeof sequence !== "number" || !Number.isSafeInteger(sequence)) {
    throw new Error("Chat sequence allocation failed validation.");
  }

  const inserted = await client.query(
    `INSERT INTO app.chat_messages
       (id, tenant_id, workspace_id, conversation_id, sequence, turn_id,
        role, content, idempotency_key, provenance)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::uuid, $7, $8, $9, $10::jsonb)
     RETURNING id::text AS id, conversation_id::text AS "conversationId",
       sequence::int AS sequence, turn_id::text AS "turnId", role, content,
       idempotency_key AS "idempotencyKey", provenance,
       created_at::text AS "createdAt"`,
    [randomUUID(), input.tenantId, input.workspaceId, input.conversationId,
      sequence, input.turnId, input.role, input.content, key, JSON.stringify(provenance)],
  );
  if (inserted.rowCount !== 1) throw new Error("Chat message insert did not return one row.");
  return { message: messageFromRow(inserted.rows[0] as Record<string, unknown>), created: true };
}
