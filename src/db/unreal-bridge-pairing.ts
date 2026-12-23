import type { DatabaseTransactionClient } from "./transaction.js";
import { isValidTenantId } from "./tenant-memberships.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const PUBLIC_KEY_PATTERN = /^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\s*$/;

function validUserSubject(value: string): boolean {
  return value.length >= 1 && value.length <= 255 && !/[\u0000-\u001f\u007f]/.test(value);
}

export interface InsertUnrealBridgePairingChallengeInput {
  readonly id: string;
  readonly tenantId: string;
  readonly userSubject: string;
  readonly challengeHash: string;
  readonly expiresAt: number;
}

export interface CompleteUnrealBridgePairingInput {
  readonly pairingId: string;
  readonly tenantId: string;
  readonly userSubject: string;
  readonly challengeHash: string;
  readonly deviceId: string;
  readonly publicKeyPem: string;
}

/** Store only the hash of the high-entropy challenge secret. */
export async function insertUnrealBridgePairingChallenge(
  client: DatabaseTransactionClient,
  input: InsertUnrealBridgePairingChallengeInput,
): Promise<void> {
  if (
    !UUID_PATTERN.test(input.id) ||
    !isValidTenantId(input.tenantId) ||
    !validUserSubject(input.userSubject) ||
    !HASH_PATTERN.test(input.challengeHash) ||
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt <= Date.now() ||
    input.expiresAt > Date.now() + 5 * 60 * 1000 + 5_000
  ) {
    throw new Error("Unreal bridge pairing challenge input is invalid.");
  }

  await client.query(
    `INSERT INTO app.unreal_bridge_pairing_challenges
       (id, tenant_id, user_subject, challenge_hash, expires_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, to_timestamp($5::double precision / 1000.0))`,
    [input.id, input.tenantId, input.userSubject, input.challengeHash, input.expiresAt],
  );
}

/**
 * Claims a challenge and inserts its device in one statement. The UPDATE takes
 * a row lock and its consumed_at predicate makes concurrent/replayed claims
 * mutually exclusive. If device insertion fails, the whole statement rolls back.
 */
export async function completeUnrealBridgePairing(
  client: DatabaseTransactionClient,
  input: CompleteUnrealBridgePairingInput,
): Promise<boolean> {
  if (
    !UUID_PATTERN.test(input.pairingId) ||
    !isValidTenantId(input.tenantId) ||
    !validUserSubject(input.userSubject) ||
    !HASH_PATTERN.test(input.challengeHash) ||
    !UUID_PATTERN.test(input.deviceId) ||
    typeof input.publicKeyPem !== "string" ||
    input.publicKeyPem.length < 80 ||
    input.publicKeyPem.length > 4096 ||
    !PUBLIC_KEY_PATTERN.test(input.publicKeyPem)
  ) {
    throw new Error("Unreal bridge pairing completion input is invalid.");
  }

  const result = await client.query(
    `WITH claimed AS (
       UPDATE app.unreal_bridge_pairing_challenges
          SET consumed_at = now()
        WHERE id = $1::uuid
          AND tenant_id = $2::uuid
          AND user_subject = $3
          AND challenge_hash = $4
          AND consumed_at IS NULL
          AND expires_at > now()
        RETURNING tenant_id, user_subject
     )
     INSERT INTO app.unreal_bridge_devices (id, tenant_id, user_subject, public_key_pem)
     SELECT $5::uuid, claimed.tenant_id, claimed.user_subject, $6
       FROM claimed
     RETURNING id`,
    [
      input.pairingId,
      input.tenantId,
      input.userSubject,
      input.challengeHash,
      input.deviceId,
      input.publicKeyPem,
    ],
  );
  return result.rowCount === 1 && result.rows.length === 1;
}
