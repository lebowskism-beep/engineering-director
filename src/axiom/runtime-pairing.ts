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
export const AXIOM_PAIRING_MAX_TTL_MS = 5 * 60 * 1000;

export interface AxiomRuntimePairingChallenge {
  challengeId: string;
  runtimeId: string;
  tenantId: string;
  workspaceId: string;
  approvedBySubject: string;
  keyId: string;
  challenge: string;
  expiresAt: number;
}

function canonicalChallenge(input: AxiomRuntimePairingChallenge): Buffer {
  if (
    !UUID_PATTERN.test(input.challengeId) ||
    !UUID_PATTERN.test(input.runtimeId) ||
    !UUID_PATTERN.test(input.tenantId) ||
    !UUID_PATTERN.test(input.workspaceId) ||
    !KEY_ID_PATTERN.test(input.keyId) ||
    !CHALLENGE_PATTERN.test(input.challenge) ||
    typeof input.approvedBySubject !== "string" ||
    input.approvedBySubject.length < 1 ||
    input.approvedBySubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.approvedBySubject) ||
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt <= 0
  ) {
    throw new Error("Axiom runtime pairing challenge is invalid.");
  }

  return Buffer.from([
    "axiom-runtime-pairing-v1",
    "engineering-director-axiom-api",
    input.challengeId,
    input.runtimeId,
    input.tenantId,
    input.workspaceId,
    input.approvedBySubject,
    input.keyId,
    input.challenge,
    String(input.expiresAt),
  ].join("\n"), "utf8");
}

export function axiomRuntimePublicKeyFingerprint(publicKeyPem: string): string {
  if (
    typeof publicKeyPem !== "string" ||
    publicKeyPem.length < 100 ||
    publicKeyPem.length > 512 ||
    !publicKeyPem.startsWith("-----BEGIN PUBLIC KEY-----") ||
    !publicKeyPem.trimEnd().endsWith("-----END PUBLIC KEY-----")
  ) {
    throw new Error("Axiom runtime public key is invalid.");
  }
  return createHash("sha256").update(publicKeyPem, "utf8").digest("hex");
}

/** Signs an operator-issued, short-lived challenge using the runtime's local Ed25519 key. */
export function signAxiomRuntimePairingChallenge(
  challenge: AxiomRuntimePairingChallenge,
  privateKey: KeyLike,
): string {
  return cryptoSign(null, canonicalChallenge(challenge), privateKey).toString("base64url");
}

/** Verifies proof of possession bound to the exact runtime, key and operator-approved workspace. */
export function verifyAxiomRuntimePairingProof(
  challenge: AxiomRuntimePairingChallenge,
  signature: string,
  publicKey: KeyLike,
  now = Date.now(),
): boolean {
  if (
    typeof signature !== "string" ||
    !SIGNATURE_PATTERN.test(signature) ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(challenge.expiresAt) ||
    challenge.expiresAt <= now ||
    challenge.expiresAt > now + AXIOM_PAIRING_MAX_TTL_MS
  ) {
    return false;
  }

  try {
    const bytes = Buffer.from(signature, "base64url");
    if (bytes.byteLength !== 64) return false;
    return cryptoVerify(null, canonicalChallenge(challenge), publicKey, bytes);
  } catch {
    return false;
  }
}
