import {
  createHash,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyLike,
} from "node:crypto";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;
const MAX_PAIRING_TTL_MS = 5 * 60 * 1000;

export interface LocalWorkerPairingChallenge {
  challengeId: string;
  tenantId: string;
  workspaceId: string;
  actorSubject: string;
  keyId: string;
  challenge: string;
  expiresAt: number;
}

function canonicalChallenge(input: LocalWorkerPairingChallenge): Buffer {
  if (
    !UUID_PATTERN.test(input.challengeId) ||
    !UUID_PATTERN.test(input.tenantId) ||
    !UUID_PATTERN.test(input.workspaceId) ||
    !KEY_ID_PATTERN.test(input.keyId) ||
    !CHALLENGE_PATTERN.test(input.challenge) ||
    typeof input.actorSubject !== "string" ||
    input.actorSubject.length < 1 ||
    input.actorSubject.length > 255 ||
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt <= 0
  ) {
    throw new Error("Worker pairing challenge is invalid.");
  }
  return Buffer.from([
    "apprentice-worker-pairing-v1",
    input.challengeId,
    input.tenantId,
    input.workspaceId,
    input.actorSubject,
    input.keyId,
    input.challenge,
    String(input.expiresAt),
  ].join("\n"), "utf8");
}

/** Hashes a canonical SPKI public key for display and audit correlation. */
export function localWorkerPublicKeyFingerprint(publicKeyPem: string): string {
  return createHash("sha256").update(publicKeyPem, "utf8").digest("hex");
}

/** Signs a short-lived pairing challenge with the worker's local Ed25519 key. */
export function signLocalWorkerPairingChallenge(
  challenge: LocalWorkerPairingChallenge,
  privateKey: KeyLike,
): string {
  return cryptoSign(null, canonicalChallenge(challenge), privateKey).toString("base64url");
}

/** Verifies proof of possession, binding the key to actor, tenant, workspace and expiry. */
export function verifyLocalWorkerPairingProof(
  challenge: LocalWorkerPairingChallenge,
  signature: string,
  publicKey: KeyLike,
  now = Date.now(),
): boolean {
  if (
    !SIGNATURE_PATTERN.test(signature) ||
    !Number.isSafeInteger(now) ||
    challenge.expiresAt <= now ||
    challenge.expiresAt > now + MAX_PAIRING_TTL_MS
  ) {
    return false;
  }
  try {
    return cryptoVerify(
      null,
      canonicalChallenge(challenge),
      publicKey,
      Buffer.from(signature, "base64url"),
    );
  } catch {
    return false;
  }
}
