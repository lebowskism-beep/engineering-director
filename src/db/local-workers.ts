import { createPublicKey } from "node:crypto";
import type { DatabaseTransactionClient } from "./transaction.js";
import { isValidTenantId } from "./tenant-memberships.js";

const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_NONCE_TTL_MS = 10 * 60 * 1000;

export interface LocalWorkerAuthenticationRecord {
  workerId: string;
  tenantId: string;
  workspaceId: string;
  pairedBySubject: string;
  publicKeyPem: string;
  status: "active" | "paused" | "revoked";
}

export interface ConsumeLocalWorkerNonceInput {
  workerId: string;
  keyId: string;
  tenantId: string;
  workspaceId: string;
  nonce: string;
  requestId: string;
  expiresAt: string;
}

/**
 * Resolves the public identity for a worker before signature verification.
 * The SECURITY DEFINER function returns only the exact worker/key pair's
 * public key and tenant/workspace binding. Callers must still verify the
 * Ed25519 signature and then establish the paired owner's signed tenant
 * transaction before consuming a nonce.
 */
export async function findLocalWorkerForAuthentication(
  client: DatabaseTransactionClient,
  workerId: string,
  keyId: string,
): Promise<LocalWorkerAuthenticationRecord | null> {
  if (!UUID_PATTERN.test(workerId) || !KEY_ID_PATTERN.test(keyId)) {
    throw new Error("Worker identity is invalid.");
  }

  const result = await client.query(
    `SELECT
       worker_id::text AS "workerId",
       tenant_id::text AS "tenantId",
       workspace_id::text AS "workspaceId",
       paired_by_subject AS "pairedBySubject",
       public_key_pem AS "publicKeyPem",
       status
     FROM app.lookup_local_worker_for_auth($1::uuid, $2)`,
    [workerId, keyId],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  if (
    row.workerId !== workerId ||
    typeof row.tenantId !== "string" || !isValidTenantId(row.tenantId) ||
    typeof row.workspaceId !== "string" || !isValidTenantId(row.workspaceId) ||
    typeof row.pairedBySubject !== "string" ||
    row.pairedBySubject.length < 1 || row.pairedBySubject.length > 255 ||
    typeof row.publicKeyPem !== "string" ||
    row.publicKeyPem.length < 100 || row.publicKeyPem.length > 512 ||
    !["active", "paused", "revoked"].includes(String(row.status))
  ) {
    throw new Error("Paired worker registry returned an invalid identity.");
  }

  let publicKey;
  try {
    publicKey = createPublicKey(row.publicKeyPem);
  } catch {
    throw new Error("Paired worker registry contains an invalid public key.");
  }
  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Paired worker registry key is not Ed25519.");
  }

  return {
    workerId,
    tenantId: row.tenantId,
    workspaceId: row.workspaceId,
    pairedBySubject: row.pairedBySubject,
    publicKeyPem: row.publicKeyPem,
    status: row.status as LocalWorkerAuthenticationRecord["status"],
  };
}

/**
 * Atomically consumes a signed request nonce. This must run inside a signed
 * tenant transaction for the worker's registered owner and exact workspace.
 * A false result means the worker is revoked or the nonce / request ID
 * was already consumed. Paused workers may report an existing lease, but the
 * claim and renewal primitives independently reject paused workers. No caller may act on a false result.
 */
export async function consumeLocalWorkerRequestNonce(
  client: DatabaseTransactionClient,
  input: ConsumeLocalWorkerNonceInput,
  now = Date.now(),
): Promise<boolean> {
  if (
    !UUID_PATTERN.test(input.workerId) ||
    !UUID_PATTERN.test(input.requestId) ||
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    !KEY_ID_PATTERN.test(input.keyId) ||
    !NONCE_PATTERN.test(input.nonce) ||
    !Number.isSafeInteger(now) || now < 0
  ) {
    throw new Error("Worker request replay identity is invalid.");
  }

  const expiry = Date.parse(input.expiresAt);
  if (
    !Number.isFinite(expiry) ||
    expiry <= now ||
    expiry > now + MAX_NONCE_TTL_MS
  ) {
    throw new Error("Worker request nonce expiry is outside the allowed window.");
  }

  const inserted = await client.query(
    `INSERT INTO app.local_worker_request_nonces (
       tenant_id, workspace_id, worker_id, nonce, request_id, expires_at
     )
     SELECT $1::uuid, $2::uuid, worker.id, $5, $6::uuid, $7::timestamptz
     FROM app.local_workers AS worker
     INNER JOIN app.workspaces AS workspace
       ON workspace.tenant_id = worker.tenant_id
      AND workspace.id = worker.workspace_id
     WHERE worker.tenant_id = $1::uuid
       AND worker.workspace_id = $2::uuid
       AND worker.id = $3::uuid
       AND worker.key_id = $4
       AND worker.status IN ('active', 'paused')
       AND workspace.status = 'active'
     ON CONFLICT DO NOTHING
     RETURNING worker_id::text AS "workerId"`,
    [
      input.tenantId,
      input.workspaceId,
      input.workerId,
      input.keyId,
      input.nonce,
      input.requestId,
      input.expiresAt,
    ],
  );
  if (inserted.rowCount !== 1) return false;

  const touched = await client.query(
    `UPDATE app.local_workers
     SET last_seen_at = now()
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND key_id = $4
       AND status IN ('active', 'paused')`,
    [input.tenantId, input.workspaceId, input.workerId, input.keyId],
  );
  if (touched.rowCount !== 1) {
    throw new Error("Paired worker was revoked while its request was being accepted.");
  }
  return true;
}
