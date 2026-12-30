import { createHash } from "node:crypto";
import {
  parseAxiomSelfAssessmentRequest,
  parseAxiomSelfAssessmentResponse,
  type AxiomSelfAssessmentRequest,
  type AxiomSelfAssessmentResponse,
} from "./runtime-protocol.js";
import { withNovaMailboxDatabaseTransaction } from "../db/transaction.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LEASE_TOKEN = /^[0-9a-f-]{72}$/i;
const SHA256 = /^[0-9a-f]{64}$/;

export interface NovaMailboxClaim {
  deliveryId: string;
  messageId: string;
  leaseToken: string;
  fencingGeneration: number;
  grantId: string;
  tenantId: string;
  workspaceId: string;
  correlationId: string;
  payloadBytes: Buffer;
  payloadSha256: string;
  payload: AxiomSelfAssessmentRequest;
  expiresAt: string;
}

function requiredString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Nova mailbox result is missing ${key}.`);
  }
  return value;
}

function requireUuid(value: string, field: string): void {
  if (!UUID.test(value)) throw new Error(`Nova mailbox ${field} is invalid.`);
}

function requireLeaseToken(value: string): void {
  if (!LEASE_TOKEN.test(value)) throw new Error("Nova mailbox lease token is invalid.");
}

function requireGeneration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError("Nova mailbox fencing generation is invalid.");
  }
}

function requireLeaseSeconds(value: number): void {
  if (!Number.isInteger(value) || value < 10 || value > 300) {
    throw new RangeError("Nova mailbox lease must be between 10 and 300 seconds.");
  }
}

/** Claims one durable Nova delivery. A null result means the queue is empty. */
export async function claimNextNovaMailboxMessage(
  leaseSeconds = 60,
): Promise<NovaMailboxClaim | null> {
  requireLeaseSeconds(leaseSeconds);
  const result = await withNovaMailboxDatabaseTransaction((client) =>
    client.query(
      `SELECT delivery_id::text AS "deliveryId",
              message_id::text AS "messageId",
              lease_token AS "leaseToken",
              fencing_generation::text AS "fencingGeneration",
              grant_id::text AS "grantId",
              tenant_id::text AS "tenantId",
              workspace_id::text AS "workspaceId",
              correlation_id::text AS "correlationId",
              payload_bytes AS "payloadBytes",
              payload_sha256 AS "payloadSha256",
              expires_at::text AS "expiresAt"
       FROM axiom_private.claim_next_for_nova($1::integer)`,
      [leaseSeconds],
    ),
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  const deliveryId = requiredString(row, "deliveryId");
  const messageId = requiredString(row, "messageId");
  const leaseToken = requiredString(row, "leaseToken");
  const grantId = requiredString(row, "grantId");
  const tenantId = requiredString(row, "tenantId");
  const workspaceId = requiredString(row, "workspaceId");
  const correlationId = requiredString(row, "correlationId");
  const payloadSha256 = requiredString(row, "payloadSha256");
  const expiresAt = requiredString(row, "expiresAt");
  const generationValue = requiredString(row, "fencingGeneration");
  const payloadValue = row.payloadBytes;

  for (const [field, value] of Object.entries({
    deliveryId, messageId, grantId, tenantId, workspaceId, correlationId,
  })) requireUuid(value, field);
  requireLeaseToken(leaseToken);
  if (!SHA256.test(payloadSha256)) throw new Error("Nova mailbox payload digest is invalid.");
  const fencingGeneration = Number(generationValue);
  requireGeneration(fencingGeneration);
  if (!(payloadValue instanceof Uint8Array)) {
    throw new Error("Nova mailbox payload bytes are invalid.");
  }
  const payloadBytes = Buffer.from(payloadValue);
  const actualDigest = createHash("sha256").update(payloadBytes).digest("hex");
  if (actualDigest !== payloadSha256) {
    throw new Error("Nova mailbox payload digest does not match its bytes.");
  }
  const payload = parseAxiomSelfAssessmentRequest(payloadBytes);
  if (payload.grantId !== grantId || payload.correlationId !== correlationId) {
    throw new Error("Nova mailbox payload identity does not match its durable envelope.");
  }
  if (!Number.isFinite(Date.parse(expiresAt))) {
    throw new Error("Nova mailbox expiry timestamp is invalid.");
  }

  return {
    deliveryId, messageId, leaseToken, fencingGeneration, grantId,
    tenantId, workspaceId, correlationId, payloadBytes, payloadSha256,
    payload, expiresAt,
  };
}

/** Renews only the current unexpired lease and its exact fencing generation. */
export async function renewNovaMailboxLease(input: {
  deliveryId: string;
  leaseToken: string;
  fencingGeneration: number;
  leaseSeconds?: number;
}): Promise<string> {
  requireUuid(input.deliveryId, "deliveryId");
  requireLeaseToken(input.leaseToken);
  requireGeneration(input.fencingGeneration);
  const leaseSeconds = input.leaseSeconds ?? 60;
  requireLeaseSeconds(leaseSeconds);
  const result = await withNovaMailboxDatabaseTransaction((client) =>
    client.query(
      `SELECT axiom_private.renew_nova_lease(
        $1::uuid, $2::text, $3::bigint, $4::integer
      )::text AS "leaseExpiresAt"`,
      [input.deliveryId, input.leaseToken, input.fencingGeneration, leaseSeconds],
    ),
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  const leaseExpiresAt = row && typeof row.leaseExpiresAt === "string" ? row.leaseExpiresAt : "";
  if (!Number.isFinite(Date.parse(leaseExpiresAt))) {
    throw new Error("Nova mailbox lease renewal returned an invalid expiry.");
  }
  return leaseExpiresAt;
}

/**
 * Validates Nova's strict protocol response and atomically completes the
 * outbound delivery while enqueuing its correlated Axiom reply.
 */
export async function completeNovaMailboxDelivery(input: {
  deliveryId: string;
  leaseToken: string;
  fencingGeneration: number;
  correlationId: string;
  responseBytes: Uint8Array;
}): Promise<string> {
  requireUuid(input.deliveryId, "deliveryId");
  requireUuid(input.correlationId, "correlationId");
  requireLeaseToken(input.leaseToken);
  requireGeneration(input.fencingGeneration);
  const response: AxiomSelfAssessmentResponse =
    parseAxiomSelfAssessmentResponse(input.responseBytes);
  if (response.correlationId !== input.correlationId) {
    throw new Error("Nova response correlation does not match the claimed message.");
  }
  const responseBytes = Buffer.from(input.responseBytes);
  const payloadSha256 = createHash("sha256").update(responseBytes).digest("hex");
  const result = await withNovaMailboxDatabaseTransaction((client) =>
    client.query(
      `SELECT axiom_private.complete_nova_delivery(
        $1::uuid, $2::text, $3::bigint, $4::bytea, $5::jsonb, $6::text
      )::text AS "replyMessageId"`,
      [
        input.deliveryId,
        input.leaseToken,
        input.fencingGeneration,
        responseBytes,
        JSON.stringify(response),
        payloadSha256,
      ],
    ),
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  const replyMessageId = row && typeof row.replyMessageId === "string" ? row.replyMessageId : "";
  requireUuid(replyMessageId, "replyMessageId");
  return replyMessageId;
}
