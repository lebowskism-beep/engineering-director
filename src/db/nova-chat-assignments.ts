import { createHash, randomBytes } from "node:crypto";
import type { DatabaseTransactionClient } from "./transaction.js";
import { NovaChatAssignmentSchema, validateNovaChatResult } from "../orchestration/nova-chat-contract.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;

export type NovaChatAssignmentStatus = "pending" | "claimed" | "completed" | "cancelled" | "expired";

export interface StoredNovaChatAssignment {
  assignmentId: string;
  conversationId: string;
  turnId: string;
  correlationId: string;
  oauthClientId: string;
  requestSha256: string;
  requestPayload: Record<string, unknown>;
  status: NovaChatAssignmentStatus;
  expiresAt: string;
  createdAt: string;
}

export class NovaChatAssignmentStoreError extends Error {
  constructor(readonly code: "invalid_input" | "not_found" | "conflict" | "expired" | "lease_lost") {
    super(code);
    this.name = "NovaChatAssignmentStoreError";
  }
}

function requireUuid(value: string): void {
  if (!UUID.test(value)) throw new NovaChatAssignmentStoreError("invalid_input");
}

function requireText(value: string, max: number): void {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) {
    throw new NovaChatAssignmentStoreError("invalid_input");
  }
}

function digest(value: unknown): { json: string; sha256: string } {
  let json: string;
  try { json = JSON.stringify(value); } catch {
    throw new NovaChatAssignmentStoreError("invalid_input");
  }
  if (typeof json !== "string" || Buffer.byteLength(json, "utf8") > 64_000) {
    throw new NovaChatAssignmentStoreError("invalid_input");
  }
  return { json, sha256: createHash("sha256").update(json, "utf8").digest("hex") };
}

function fromRow(row: Record<string, unknown>): StoredNovaChatAssignment {
  if (
    typeof row.assignmentId !== "string" || typeof row.conversationId !== "string" ||
    typeof row.turnId !== "string" || typeof row.correlationId !== "string" ||
    typeof row.oauthClientId !== "string" || typeof row.requestSha256 !== "string" ||
    typeof row.requestPayload !== "object" || row.requestPayload === null || Array.isArray(row.requestPayload) ||
    !["pending", "claimed", "completed", "cancelled", "expired"].includes(String(row.status)) ||
    typeof row.expiresAt !== "string" || typeof row.createdAt !== "string"
  ) throw new Error("Stored Nova chat assignment failed validation.");
  return row as unknown as StoredNovaChatAssignment;
}

const RETURNING = `
  id::text AS "assignmentId",
  conversation_id::text AS "conversationId",
  turn_id::text AS "turnId",
  correlation_id::text AS "correlationId",
  oauth_client_id AS "oauthClientId",
  request_sha256 AS "requestSha256",
  request_payload AS "requestPayload",
  status,
  expires_at::text AS "expiresAt",
  created_at::text AS "createdAt"`;

export async function createNovaChatAssignment(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    conversationId: string;
    userSubject: string;
    oauthClientId: string;
    turnId: string;
    correlationId: string;
    idempotencyKey: string;
    requestPayload: Record<string, unknown>;
  },
): Promise<{ assignment: StoredNovaChatAssignment; created: boolean }> {
  for (const value of [input.tenantId, input.workspaceId, input.conversationId, input.turnId, input.correlationId]) requireUuid(value);
  requireText(input.userSubject, 255);
  requireText(input.oauthClientId, 255);
  requireText(input.idempotencyKey, 200);
  if (typeof input.requestPayload !== "object" || input.requestPayload === null || Array.isArray(input.requestPayload)) {
    throw new NovaChatAssignmentStoreError("invalid_input");
  }
  const parsedAssignment = NovaChatAssignmentSchema.safeParse(input.requestPayload);
  if (!parsedAssignment.success) throw new NovaChatAssignmentStoreError("invalid_input");
  const assignmentContract = parsedAssignment.data;
  if (assignmentContract.tenantId !== input.tenantId || assignmentContract.workspaceId !== input.workspaceId ||
      assignmentContract.conversationId !== input.conversationId || assignmentContract.turnId !== input.turnId ||
      assignmentContract.idempotencyKey !== input.idempotencyKey || assignmentContract.laneId !== "nova-chat" ||
      assignmentContract.billingPolicy !== "free-only") {
    throw new NovaChatAssignmentStoreError("invalid_input");
  }
  const expiresAtMs = Date.parse(assignmentContract.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now() || expiresAtMs > Date.now() + 24 * 60 * 60_000) {
    throw new NovaChatAssignmentStoreError("invalid_input");
  }
  const payload = digest(assignmentContract);
  // The durable row ID must match the assignment ID inside the immutable contract.
  // Otherwise the MCP claim handle and the result's assignment identity diverge.
  const id = assignmentContract.assignmentId;
  const inserted = await client.query(
    `INSERT INTO app.nova_chat_assignments (
       id, tenant_id, workspace_id, conversation_id, created_by_subject,
       oauth_client_id, turn_id, correlation_id, idempotency_key,
       request_sha256, request_payload, expires_at
     ) VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7::uuid, $8::uuid,
       $9, $10, $11::jsonb, $12::timestamptz
     )
     ON CONFLICT (tenant_id, conversation_id, idempotency_key) DO NOTHING
     RETURNING ${RETURNING}`,
    [id, input.tenantId, input.workspaceId, input.conversationId, input.userSubject,
      input.oauthClientId, input.turnId, input.correlationId, input.idempotencyKey,
      payload.sha256, payload.json, assignmentContract.expiresAt],
  );
  if (inserted.rowCount === 1) {
    return { assignment: fromRow(inserted.rows[0] as Record<string, unknown>), created: true };
  }

  const existing = await client.query(
    `SELECT ${RETURNING}
     FROM app.nova_chat_assignments
     WHERE tenant_id = $1::uuid AND conversation_id = $2::uuid
       AND idempotency_key = $3 AND created_by_subject = $4
     FOR UPDATE`,
    [input.tenantId, input.conversationId, input.idempotencyKey, input.userSubject],
  );
  if (existing.rowCount !== 1) throw new NovaChatAssignmentStoreError("conflict");
  const assignment = fromRow(existing.rows[0] as Record<string, unknown>);
  if (assignment.requestSha256 !== payload.sha256 || assignment.oauthClientId !== input.oauthClientId ||
      assignment.turnId !== input.turnId) {
    throw new NovaChatAssignmentStoreError("conflict");
  }
  return { assignment, created: false };
}


export async function listPendingNovaChatAssignments(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    userSubject: string;
    oauthClientId: string;
    limit?: number;
  },
): Promise<StoredNovaChatAssignment[]> {
  requireUuid(input.tenantId);
  requireUuid(input.workspaceId);
  requireText(input.userSubject, 255);
  requireText(input.oauthClientId, 255);
  const limit = input.limit ?? 5;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new NovaChatAssignmentStoreError("invalid_input");
  }
  const result = await client.query(
    `SELECT ${RETURNING}
     FROM app.nova_chat_assignments
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND created_by_subject = $3 AND oauth_client_id = $4
       AND expires_at > now()
       AND (status = 'pending' OR (status = 'claimed' AND lease_expires_at <= now()))
     ORDER BY created_at ASC, id ASC
     LIMIT $5`,
    [input.tenantId, input.workspaceId, input.userSubject, input.oauthClientId, limit],
  );
  return result.rows.map((row) => fromRow(row as Record<string, unknown>));
}

/** Claim is atomic and returns a one-time capability whose hash alone is persisted. */
export async function claimNovaChatAssignment(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    assignmentId: string;
    oauthClientId: string;
    leaseMs?: number;
  },
): Promise<{ assignment: StoredNovaChatAssignment; claimToken: string; leaseExpiresAt: string }> {
  for (const value of [input.tenantId, input.workspaceId, input.assignmentId]) requireUuid(value);
  requireText(input.oauthClientId, 255);
  const leaseMs = input.leaseMs ?? 90_000;
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 15_000 || leaseMs > 5 * 60_000) {
    throw new NovaChatAssignmentStoreError("invalid_input");
  }
  const claimToken = randomBytes(32).toString("base64url");
  const claimHash = createHash("sha256").update(claimToken, "utf8").digest("hex");
  const result = await client.query(
    `UPDATE app.nova_chat_assignments
     SET status = 'claimed', claim_token_sha256 = $4,
         claimed_at = now(),
         lease_expires_at = LEAST(expires_at, now() + ($5::bigint * interval '1 millisecond')),
         updated_at = now()
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND id = $3::uuid AND oauth_client_id = $6
       AND expires_at > now()
       AND (status = 'pending' OR (status = 'claimed' AND lease_expires_at <= now()))
     RETURNING ${RETURNING}, lease_expires_at::text AS "leaseExpiresAt"`,
    [input.tenantId, input.workspaceId, input.assignmentId, claimHash, leaseMs, input.oauthClientId],
  );
  if (result.rowCount !== 1) throw new NovaChatAssignmentStoreError("not_found");
  const row = result.rows[0] as Record<string, unknown>;
  if (typeof row.leaseExpiresAt !== "string") throw new Error("Nova chat lease failed validation.");
  return { assignment: fromRow(row), claimToken, leaseExpiresAt: row.leaseExpiresAt };
}

/** Result submission is lease-bound and idempotent for byte-identical results. */
export async function completeNovaChatAssignment(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    assignmentId: string;
    oauthClientId: string;
    claimToken: string;
    resultPayload: Record<string, unknown>;
  },
): Promise<{ assignment: StoredNovaChatAssignment; created: boolean }> {
  for (const value of [input.tenantId, input.workspaceId, input.assignmentId]) requireUuid(value);
  requireText(input.oauthClientId, 255);
  requireText(input.claimToken, 256);
  if (typeof input.resultPayload !== "object" || input.resultPayload === null || Array.isArray(input.resultPayload)) {
    throw new NovaChatAssignmentStoreError("invalid_input");
  }
  const payload = digest(input.resultPayload);
  const claimHash = createHash("sha256").update(input.claimToken, "utf8").digest("hex");
  const locked = await client.query(
    `SELECT ${RETURNING}, result_sha256 AS "resultSha256",
       claim_token_sha256 AS "claimTokenSha256", lease_expires_at AS "leaseExpiresAt"
     FROM app.nova_chat_assignments
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND id = $3::uuid AND oauth_client_id = $4
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, input.assignmentId, input.oauthClientId],
  );
  if (locked.rowCount !== 1) throw new NovaChatAssignmentStoreError("not_found");
  const row = locked.rows[0] as Record<string, unknown>;
  if (row.status === "completed") {
    if (row.claimTokenSha256 !== claimHash) throw new NovaChatAssignmentStoreError("lease_lost");
    if (row.resultSha256 !== payload.sha256) throw new NovaChatAssignmentStoreError("conflict");
    return { assignment: fromRow(row), created: false };
  }
  if (row.status !== "claimed" || row.claimTokenSha256 !== claimHash) {
    throw new NovaChatAssignmentStoreError("lease_lost");
  }
  const parsedAssignment = NovaChatAssignmentSchema.safeParse(row.requestPayload);
  if (!parsedAssignment.success) throw new NovaChatAssignmentStoreError("invalid_input");
  const assignmentContract = parsedAssignment.data;
  const validatedResult = validateNovaChatResult(assignmentContract, input.resultPayload);
  const validatedPayload = digest(validatedResult);
  const updated = await client.query(
    `UPDATE app.nova_chat_assignments
     SET status = 'completed', result_payload = $4::jsonb, result_sha256 = $5,
         completed_at = now(), updated_at = now()
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
       AND status = 'claimed' AND claim_token_sha256 = $6
       AND lease_expires_at > now() AND expires_at > now()
     RETURNING ${RETURNING}`,
    [input.tenantId, input.workspaceId, input.assignmentId, validatedPayload.json, validatedPayload.sha256, claimHash],
  );
  if (updated.rowCount !== 1) throw new NovaChatAssignmentStoreError("lease_lost");
  return { assignment: fromRow(updated.rows[0] as Record<string, unknown>), created: true };
}


/** User cancellation invalidates any outstanding claim token under the same row lock used by completion. */
export async function cancelNovaChatAssignment(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    assignmentId: string;
    userSubject: string;
  },
): Promise<{ assignment: StoredNovaChatAssignment; cancelled: boolean }> {
  for (const value of [input.tenantId, input.workspaceId, input.assignmentId]) requireUuid(value);
  requireText(input.userSubject, 255);
  const locked = await client.query(
    `SELECT ${RETURNING}
     FROM app.nova_chat_assignments
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND id = $3::uuid AND created_by_subject = $4
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, input.assignmentId, input.userSubject],
  );
  if (locked.rowCount !== 1) throw new NovaChatAssignmentStoreError("not_found");
  const assignment = fromRow(locked.rows[0] as Record<string, unknown>);
  if (assignment.status === "cancelled") return { assignment, cancelled: false };
  if (assignment.status === "completed") throw new NovaChatAssignmentStoreError("conflict");
  if (assignment.status === "expired" || Date.parse(assignment.expiresAt) <= Date.now()) {
    throw new NovaChatAssignmentStoreError("expired");
  }
  if (assignment.status !== "pending" && assignment.status !== "claimed") {
    throw new NovaChatAssignmentStoreError("conflict");
  }
  const updated = await client.query(
    `UPDATE app.nova_chat_assignments
     SET status = 'cancelled', claim_token_sha256 = NULL,
         lease_expires_at = NULL, updated_at = now()
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND id = $3::uuid AND created_by_subject = $4
       AND status IN ('pending', 'claimed') AND expires_at > now()
     RETURNING ${RETURNING}`,
    [input.tenantId, input.workspaceId, input.assignmentId, input.userSubject],
  );
  if (updated.rowCount !== 1) throw new NovaChatAssignmentStoreError("conflict");
  return { assignment: fromRow(updated.rows[0] as Record<string, unknown>), cancelled: true };
}
