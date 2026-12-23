import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify,
} from "node:crypto";
import { isValidTenantId } from "../db/tenant-memberships.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;
const MAX_PUBLIC_KEY_PEM_BYTES = 4096;

export interface UnrealBridgePairingChallenge {
  readonly pairingId: string;
  readonly challenge: string;
  readonly expiresAt: number;
}

export interface UnrealBridgePairingProof {
  readonly pairingId: string;
  readonly challenge: string;
  readonly deviceId: string;
  readonly publicKeyPem: string;
  readonly signature: string;
}

export type UnrealBridgePairingVerification =
  | {
      readonly ok: true;
      readonly pairingId: string;
      readonly deviceId: string;
      readonly challengeHash: string;
      readonly publicKeyPem: string;
    }
  | { readonly ok: false; readonly reason: "invalid_pairing_proof" };

function validUserSubject(value: string): boolean {
  return value.length >= 1 && value.length <= 255 && !/[\u0000-\u001f\u007f]/.test(value);
}

export function createUnrealBridgePairingChallenge(
  now = Date.now(),
): UnrealBridgePairingChallenge {
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new RangeError("Pairing challenge clock value is invalid.");
  }
  return {
    pairingId: randomUUID(),
    challenge: randomBytes(32).toString("base64url"),
    expiresAt: now + 5 * 60 * 1000,
  };
}

function pairingSigningPayload(
  pairingId: string,
  tenantId: string,
  userSubject: string,
  deviceId: string,
  challenge: string,
  publicKeyDer: Buffer,
): string {
  const publicKeyDigest = createHash("sha256").update(publicKeyDer).digest("base64url");
  return JSON.stringify([
    "engineering-director-unreal-bridge-pairing-v1",
    pairingId,
    tenantId,
    userSubject,
    deviceId,
    challenge,
    publicKeyDigest,
  ]);
}

/** Exported so the local companion can sign exactly the same canonical tuple. */
export function createUnrealBridgePairingSigningPayload(
  proof: Omit<UnrealBridgePairingProof, "signature">,
  tenantId: string,
  userSubject: string,
): string {
  if (
    !UUID_PATTERN.test(proof.pairingId) ||
    !UUID_PATTERN.test(proof.deviceId) ||
    !CHALLENGE_PATTERN.test(proof.challenge) ||
    !isValidTenantId(tenantId) ||
    !validUserSubject(userSubject)
  ) {
    throw new TypeError("Unreal bridge pairing signing inputs are invalid.");
  }
  const challengeBytes = Buffer.from(proof.challenge, "base64url");
  if (challengeBytes.byteLength !== 32 || challengeBytes.toString("base64url") !== proof.challenge) {
    throw new TypeError("Unreal bridge pairing challenge is malformed.");
  }
  if (typeof proof.publicKeyPem !== "string" || Buffer.byteLength(proof.publicKeyPem, "utf8") > MAX_PUBLIC_KEY_PEM_BYTES) {
    throw new TypeError("Unreal bridge pairing public key is invalid.");
  }
  const key = createPublicKey(proof.publicKeyPem);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new TypeError("Unreal bridge pairing requires an Ed25519 public key.");
  }
  const der = key.export({ type: "spki", format: "der" });
  return pairingSigningPayload(
    proof.pairingId, tenantId, userSubject, proof.deviceId, proof.challenge, Buffer.from(der),
  );
}

/** Verify possession of the private key bound to the supplied Ed25519 public key. */
export function verifyUnrealBridgePairingProof(
  value: unknown,
  tenantId: string,
  userSubject: string,
): UnrealBridgePairingVerification {
  if (
    !isValidTenantId(tenantId) ||
    !validUserSubject(userSubject) ||
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) return { ok: false, reason: "invalid_pairing_proof" };

  const proof = value as Record<string, unknown>;
  const allowed = ["pairingId", "challenge", "deviceId", "publicKeyPem", "signature"];
  if (
    Object.keys(proof).length !== allowed.length ||
    Object.keys(proof).some((key) => !allowed.includes(key)) ||
    typeof proof.pairingId !== "string" ||
    !UUID_PATTERN.test(proof.pairingId) ||
    typeof proof.deviceId !== "string" ||
    !UUID_PATTERN.test(proof.deviceId) ||
    typeof proof.challenge !== "string" ||
    !CHALLENGE_PATTERN.test(proof.challenge) ||
    typeof proof.publicKeyPem !== "string" ||
    Buffer.byteLength(proof.publicKeyPem, "utf8") > MAX_PUBLIC_KEY_PEM_BYTES ||
    typeof proof.signature !== "string" ||
    !SIGNATURE_PATTERN.test(proof.signature)
  ) return { ok: false, reason: "invalid_pairing_proof" };

  try {
    const challengeBytes = Buffer.from(proof.challenge, "base64url");
    if (challengeBytes.byteLength !== 32 || challengeBytes.toString("base64url") !== proof.challenge) {
      return { ok: false, reason: "invalid_pairing_proof" };
    }

    const publicKey = createPublicKey(proof.publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519") {
      return { ok: false, reason: "invalid_pairing_proof" };
    }
    const der = Buffer.from(publicKey.export({ type: "spki", format: "der" }));
    const signature = Buffer.from(proof.signature, "base64url");
    if (signature.byteLength !== 64 || signature.toString("base64url") !== proof.signature) {
      return { ok: false, reason: "invalid_pairing_proof" };
    }

    const payload = pairingSigningPayload(
      proof.pairingId, tenantId, userSubject, proof.deviceId, proof.challenge, der,
    );
    if (!verify(null, Buffer.from(payload, "utf8"), publicKey, signature)) {
      return { ok: false, reason: "invalid_pairing_proof" };
    }

    return {
      ok: true,
      pairingId: proof.pairingId,
      deviceId: proof.deviceId,
      challengeHash: createHash("sha256").update(challengeBytes).digest("hex"),
      publicKeyPem: String(publicKey.export({ type: "spki", format: "pem" })),
    };
  } catch {
    return { ok: false, reason: "invalid_pairing_proof" };
  }
}
