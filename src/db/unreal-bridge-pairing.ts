import { createPublicKey } from "node:crypto";
import type { DatabaseTransactionClient } from "./transaction.js";
import { isValidTenantId } from "./tenant-memberships.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PUBLIC_KEY_PATTERN = /^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\s*$/;
const MAX_PAIRING_TTL_MS = 5 * 60 * 1000;
const MAX_FAILED_PAIRING_ATTEMPTS = 5;
const MAX_PENDING_PAIRING_SESSIONS_PER_USER = 5;

export interface CreateUnrealBridgePairingSessionInput {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly userSubject: string;
  readonly secretHash: Buffer;
  readonly challenge: string;
  readonly deviceName: string;
  readonly expiresAt: number;
}

export interface UnrealBridgePairingSession {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly userSubject: string;
  readonly secretHash: Buffer;
  readonly challenge: string;
  readonly deviceName: string;
  readonly expiresAt: number;
  readonly failedAttempts: number;
}

function validUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function validUserSubject(value: string): boolean {
  return value.length >= 1 && value.length <= 255 && !/[\u0000-\u001f\u007f]/.test(value);
}

function validDeviceName(value: string): boolean {
  return value.trim() === value && value.length >= 1 && value.length <= 80 &&
    !/[\u0000-\u001f\u007f]/.test(value);
}

/** Persist only the SHA-256 pairing-secret hash, never the one-time secret. */
export async function createUnrealBridgePairingSession(
  client: DatabaseTransactionClient,
  input: CreateUnrealBridgePairingSessionInput,
  now = Date.now(),
): Promise<boolean> {
  if (
    !validUuid(input.sessionId) ||
    !isValidTenantId(input.tenantId) ||
    !validUserSubject(input.userSubject) ||
    !Buffer.isBuffer(input.secretHash) ||
    input.secretHash.byteLength !== 32 ||
    !CHALLENGE_PATTERN.test(input.challenge) ||
    !validDeviceName(input.deviceName) ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt <= now ||
    input.expiresAt > now + MAX_PAIRING_TTL_MS
  ) {
    throw new Error("Unreal bridge pairing session input is invalid.");
  }

  // Serialize session creation for this tenant/user pair before counting.
  // This makes the pending-session cap reliable under concurrent requests.
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
    [`${input.tenantId}:${input.userSubject}`],
  );
  const outstanding = await client.query(
    `SELECT count(*)::int AS count
     FROM app.unreal_bridge_pairing_sessions
     WHERE tenant_id = $1::uuid
       AND user_subject = $2
       AND status = 'pending'
       AND failed_attempts < $3
       AND expires_at > to_timestamp($4::double precision / 1000.0)`,
    [input.tenantId, input.userSubject, MAX_FAILED_PAIRING_ATTEMPTS, now],
  );
  const count = Number((outstanding.rows[0] as Record<string, unknown> | undefined)?.count ?? 0);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error("Stored Unreal bridge pairing session count is malformed.");
  }
  if (count >= MAX_PENDING_PAIRING_SESSIONS_PER_USER) return false;

  await client.query(
    `INSERT INTO app.unreal_bridge_pairing_sessions (
       id, tenant_id, user_subject, secret_hash, challenge, device_name, expires_at
     ) VALUES (
       $1::uuid, $2::uuid, $3, $4, $5, $6,
       to_timestamp($7::double precision / 1000.0)
     )`,
    [
      input.sessionId,
      input.tenantId,
      input.userSubject,
      input.secretHash,
      input.challenge,
      input.deviceName,
      input.expiresAt,
    ],
  );
  return true;
}

/** Lock and read one still-pending session before verifying its secret and key proof. */
export async function lockPendingUnrealBridgePairingSession(
  client: DatabaseTransactionClient,
  sessionId: string,
  now = Date.now(),
): Promise<UnrealBridgePairingSession | null> {
  if (!validUuid(sessionId) || !Number.isSafeInteger(now) || now < 0) {
    throw new Error("Unreal bridge pairing session lookup is invalid.");
  }
  const result = await client.query(
    `SELECT id AS "sessionId",
            tenant_id AS "tenantId",
            user_subject AS "userSubject",
            secret_hash AS "secretHash",
            challenge,
            device_name AS "deviceName",
            (extract(epoch FROM expires_at) * 1000)::bigint AS "expiresAt",
            failed_attempts AS "failedAttempts"
     FROM app.unreal_bridge_pairing_sessions
     WHERE id = $1::uuid
       AND status = 'pending'
       AND expires_at > to_timestamp($2::double precision / 1000.0)
       AND failed_attempts < $3
     FOR UPDATE`,
    [sessionId, now, MAX_FAILED_PAIRING_ATTEMPTS],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  if (
    typeof row.sessionId !== "string" ||
    typeof row.tenantId !== "string" ||
    typeof row.userSubject !== "string" ||
    !Buffer.isBuffer(row.secretHash) ||
    typeof row.challenge !== "string" ||
    typeof row.deviceName !== "string" ||
    !Number.isSafeInteger(Number(row.expiresAt)) ||
    !Number.isInteger(row.failedAttempts)
  ) {
    throw new Error("Stored Unreal bridge pairing session is malformed.");
  }
  return {
    sessionId: row.sessionId,
    tenantId: row.tenantId,
    userSubject: row.userSubject,
    secretHash: row.secretHash,
    challenge: row.challenge,
    deviceName: row.deviceName,
    expiresAt: Number(row.expiresAt),
    failedAttempts: row.failedAttempts as number,
  };
}

/** Count a failed secret/proof attempt and lock the session on the fifth failure. */
export async function recordUnrealBridgePairingFailure(
  client: DatabaseTransactionClient,
  sessionId: string,
): Promise<number> {
  if (!validUuid(sessionId)) throw new Error("Unreal bridge pairing session ID is invalid.");
  const result = await client.query(
    `UPDATE app.unreal_bridge_pairing_sessions
     SET failed_attempts = failed_attempts + 1,
         status = CASE
           WHEN failed_attempts + 1 >= $2 THEN 'locked'
           ELSE status
         END
     WHERE id = $1::uuid
       AND status = 'pending'
       AND failed_attempts < $2
     RETURNING failed_attempts AS "failedAttempts"`,
    [sessionId, MAX_FAILED_PAIRING_ATTEMPTS],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  return row && Number.isInteger(row.failedAttempts) ? row.failedAttempts as number : 0;
}

/**
 * Consume a pairing session and register its device atomically. Call only after
 * the caller has locked the session and verified the one-time secret and proof.
 * The surrounding transaction must roll back if any subsequent step fails.
 */
export async function completeUnrealBridgePairingSession(
  client: DatabaseTransactionClient,
  input: { readonly sessionId: string; readonly deviceId: string; readonly publicKeyPem: string },
  now = Date.now(),
): Promise<{ readonly deviceId: string; readonly tenantId: string } | null> {
  if (
    !validUuid(input.sessionId) ||
    !validUuid(input.deviceId) ||
    typeof input.publicKeyPem !== "string" ||
    input.publicKeyPem.length < 80 ||
    input.publicKeyPem.length > 4096 ||
    !PUBLIC_KEY_PATTERN.test(input.publicKeyPem) ||
    !Number.isSafeInteger(now) ||
    now < 0
  ) {
    throw new Error("Unreal bridge pairing completion input is invalid.");
  }
  let publicKeyPem: string;
  try {
    const publicKey = createPublicKey(input.publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519") {
      throw new Error("The companion key must use Ed25519.");
    }
    publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  } catch {
    throw new Error("Unreal bridge pairing completion input is invalid.");
  }
  const result = await client.query(
    `WITH consumed AS (
       UPDATE app.unreal_bridge_pairing_sessions
       SET status = 'consumed', consumed_at = now()
       WHERE id = $1::uuid
         AND status = 'pending'
         AND expires_at > to_timestamp($4::double precision / 1000.0)
         AND failed_attempts < $5
       RETURNING tenant_id, user_subject, device_name
     )
     INSERT INTO app.unreal_bridge_devices (
       id, tenant_id, user_subject, display_name, public_key_pem
     )
     SELECT $2::uuid, consumed.tenant_id, consumed.user_subject, consumed.device_name, $3
     FROM consumed
     RETURNING id, tenant_id`,
    [input.sessionId, input.deviceId, publicKeyPem, now, MAX_FAILED_PAIRING_ATTEMPTS],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  return result.rowCount === 1 &&
    typeof row?.id === "string" &&
    typeof row?.tenant_id === "string"
    ? { deviceId: row.id, tenantId: row.tenant_id }
    : null;
}


const DEFAULT_PAIRING_CLEANUP_BATCH_SIZE = 1_000;
const MAX_PAIRING_CLEANUP_BATCH_SIZE = 5_000;

/**
 * Bounded maintenance cleanup for expired/locked sessions and old consumed sessions.
 * Invoke only from a trusted server-side maintenance worker, never a user-facing API.
 */
export async function pruneExpiredUnrealBridgePairingSessions(
  client: DatabaseTransactionClient,
  batchSize = DEFAULT_PAIRING_CLEANUP_BATCH_SIZE,
  now = Date.now(),
): Promise<number> {
  if (
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > MAX_PAIRING_CLEANUP_BATCH_SIZE ||
    !Number.isSafeInteger(now) ||
    now < 0
  ) {
    throw new Error("Unreal bridge pairing cleanup options are invalid.");
  }

  const result = await client.query(
    `WITH candidates AS (
       SELECT id
       FROM app.unreal_bridge_pairing_sessions
       WHERE (
         status IN ('pending', 'locked', 'expired')
         AND expires_at <= to_timestamp($2::double precision / 1000.0)
       ) OR (
         status = 'consumed'
         AND consumed_at <= to_timestamp($2::double precision / 1000.0) - interval '7 days'
       )
       ORDER BY expires_at ASC, id
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     DELETE FROM app.unreal_bridge_pairing_sessions AS session
     USING candidates
     WHERE session.id = candidates.id
     RETURNING session.id`,
    [batchSize, now],
  );

  return result.rowCount ?? result.rows.length;
}
