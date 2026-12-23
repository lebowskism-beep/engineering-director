import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
} from "node:crypto";

const PAIRING_SECRET_BYTES = 32;
const PAIRING_CHALLENGE_BYTES = 32;
const PAIRING_TTL_MS = 5 * 60 * 1000;
const BASE64URL_32_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface UnrealBridgePairingMaterial {
  readonly sessionId: string;
  /** Return this once to the user. Store only secretHash on the server. */
  readonly pairingSecret: string;
  /** Send to the companion; its private key must sign this challenge. */
  readonly challenge: string;
  readonly secretHash: Buffer;
  readonly challengeBytes: Buffer;
  readonly expiresAt: number;
}

function decodeCanonical32(value: string): Buffer | null {
  if (!BASE64URL_32_PATTERN.test(value)) return null;
  const decoded = Buffer.from(value, "base64url");
  return decoded.byteLength === 32 && decoded.toString("base64url") === value
    ? decoded
    : null;
}

/** Create a high-entropy, single-use pairing secret and Ed25519 proof challenge. */
export function createUnrealBridgePairingMaterial(now = Date.now()): UnrealBridgePairingMaterial {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + PAIRING_TTL_MS)) {
    throw new RangeError("Pairing creation time must be a non-negative safe integer.");
  }
  const secretBytes = randomBytes(PAIRING_SECRET_BYTES);
  const challengeBytes = randomBytes(PAIRING_CHALLENGE_BYTES);
  const pairingSecret = secretBytes.toString("base64url");
  const secretHash = createHash("sha256").update(secretBytes).digest();
  secretBytes.fill(0);
  return {
    sessionId: randomUUID(),
    pairingSecret,
    challenge: challengeBytes.toString("base64url"),
    secretHash,
    challengeBytes,
    expiresAt: now + PAIRING_TTL_MS,
  };
}

/** Hash a supplied one-time pairing secret, rejecting non-canonical encodings. */
export function hashUnrealBridgePairingSecret(value: unknown): Buffer | null {
  if (typeof value !== "string") return null;
  const decoded = decodeCanonical32(value);
  return decoded ? createHash("sha256").update(decoded).digest() : null;
}

/** Compare a submitted pairing secret hash with the stored hash in constant time. */
export function matchesUnrealBridgePairingSecret(
  suppliedSecret: unknown,
  expectedHash: unknown,
): boolean {
  const actual = hashUnrealBridgePairingSecret(suppliedSecret);
  if (!actual || !Buffer.isBuffer(expectedHash) || expectedHash.byteLength !== actual.byteLength) {
    return false;
  }
  return timingSafeEqual(actual, expectedHash);
}

/** Validate and canonicalize an Ed25519 SPKI public key received from a companion. */
export function normalizeUnrealBridgePublicKeyPem(value: unknown): string | null {
  if (typeof value !== "string" || value.length < 80 || value.length > 4096) return null;
  try {
    const key = createPublicKey(value);
    if (key.asymmetricKeyType !== "ed25519") return null;
    const pem = key.export({ type: "spki", format: "pem" });
    return typeof pem === "string" && pem.length <= 4096 ? pem : null;
  } catch {
    return null;
  }
}

function pairingProofPayload(sessionId: string, challenge: string): Buffer | null {
  if (!UUID_PATTERN.test(sessionId) || !decodeCanonical32(challenge)) return null;
  return Buffer.from(JSON.stringify([
    "engineering-director-unreal-pairing",
    1,
    sessionId,
    challenge,
  ]), "utf8");
}

/** Sign the pairing challenge with the device's Ed25519 private key. */
export function signUnrealBridgePairingProof(
  sessionId: string,
  challenge: string,
  privateKeyPem: string,
): string {
  const payload = pairingProofPayload(sessionId, challenge);
  if (!payload) throw new TypeError("The Unreal bridge pairing challenge is invalid.");
  if (typeof privateKeyPem !== "string" || !privateKeyPem.includes("PRIVATE KEY")) {
    throw new TypeError("An Ed25519 private key in PEM format is required.");
  }
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new TypeError("The Unreal bridge pairing key must use Ed25519.");
  }
  return sign(null, payload, key).toString("base64url");
}

/** Verify proof of possession of the private key corresponding to a submitted public key. */
export function verifyUnrealBridgePairingProof(
  sessionId: string,
  challenge: string,
  signature: unknown,
  publicKeyPem: string,
): boolean {
  const payload = pairingProofPayload(sessionId, challenge);
  if (
    !payload ||
    typeof signature !== "string" ||
    !SIGNATURE_PATTERN.test(signature)
  ) return false;
  const signatureBytes = Buffer.from(signature, "base64url");
  if (
    signatureBytes.byteLength !== 64 ||
    signatureBytes.toString("base64url") !== signature
  ) return false;
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") return false;
    return verify(null, payload, key, signatureBytes);
  } catch {
    return false;
  }
}

export function isValidUnrealBridgeDeviceName(value: unknown): value is string {
  return typeof value === "string" &&
    value.trim() === value &&
    value.length >= 1 &&
    value.length <= 80 &&
    !/[\u0000-\u001f\u007f]/.test(value);
}
