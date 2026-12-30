import {
  createHash,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyLike,
} from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const MAX_TTL_MS = 5 * 60 * 1000;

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
    !UUID.test(input.challengeId) ||
    !UUID.test(input.runtimeId) ||
    !UUID.test(input.tenantId) ||
    !UUID.test(input.workspaceId) ||
    !KEY_ID.test(input.keyId) ||
    !CHALLENGE.test(input.challenge) ||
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
    "engineering-director-axiom-pairing",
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

/** SHA-256 fingerprint of the canonical SPKI public-key PEM. */
export function axiomRuntimePublicKeyFingerprint(publicKeyPem: string): string {
  if (typeof publicKeyPem !== "string" || publicKeyPem.length < 100 || publicKeyPem.length > 512) {
    throw new Error("Axiom runtime public key is invalid.");
  }
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error("Axiom runtime public key must use Ed25519.");
    }
    const canonicalPem = key.export({ type: "spki", format: "pem" }).toString();
    return createHash("sha256").update(canonicalPem, "utf8").digest("hex");
  } catch {
    throw new Error("Axiom runtime public key is invalid.");
  }
}

/** Creates proof of possession using the Axiom host's Ed25519 private key. */
export function signAxiomRuntimePairingChallenge(
  challenge: AxiomRuntimePairingChallenge,
  privateKey: KeyLike,
): string {
  return cryptoSign(null, canonicalChallenge(challenge), privateKey).toString("base64url");
}

/** Verifies proof against the exact operator-approved runtime/workspace challenge. */
export function verifyAxiomRuntimePairingProof(
  challenge: AxiomRuntimePairingChallenge,
  signature: string,
  publicKey: KeyLike,
  now = Date.now(),
): boolean {
  if (
    typeof signature !== "string" ||
    !SIGNATURE.test(signature) ||
    !Number.isSafeInteger(now) ||
    challenge.expiresAt <= now ||
    challenge.expiresAt > now + MAX_TTL_MS
  ) return false;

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
