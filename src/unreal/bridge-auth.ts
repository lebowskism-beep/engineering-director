import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import {
  parseUnrealBridgeV2Request,
  type UnrealBridgeV2Request,
} from "./bridge-protocol-v2.js";

const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;

export interface UnrealBridgeDeviceKeyPair {
  /** Keep this key in the operating system credential store. Never upload it. */
  readonly privateKeyPem: string;
  /** Register this public key with the authenticated pairing service. */
  readonly publicKeyPem: string;
}

export interface UnrealBridgeSignedRequest {
  readonly request: UnrealBridgeV2Request;
  readonly signature: string;
}

export interface UnrealBridgeNonceClaim {
  readonly deviceId: string;
  readonly nonce: string;
  readonly expiresAt: number;
}

/**
 * Must atomically claim a nonce in durable storage. Return false when already
 * claimed. A process-local Set is insufficient because it loses replay history
 * on restart and cannot coordinate multiple bridge workers.
 */
export type ConsumeUnrealBridgeNonce = (claim: UnrealBridgeNonceClaim) => Promise<boolean>;

export type VerifyUnrealBridgeSignedRequestResult =
  | { readonly ok: true; readonly request: UnrealBridgeV2Request }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid_envelope"
        | "invalid_public_key"
        | "invalid_signature"
        | "replayed_request"
        | "replay_store_unavailable";
    };

/** Create an Ed25519 identity. The private key must remain on the paired device. */
export function createUnrealBridgeDeviceKeyPair(): UnrealBridgeDeviceKeyPair {
  const pair = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { privateKeyPem: pair.privateKey, publicKeyPem: pair.publicKey };
}

function canonicalPayload(request: UnrealBridgeV2Request): string {
  // A tuple gives the signature a canonical field order independent of the
  // JSON property order used by a caller or transport serializer.
  if (request.command === "capabilities") {
    return JSON.stringify([
      request.protocolVersion,
      request.requestId,
      request.deviceId,
      request.issuedAt,
      request.expiresAt,
      request.nonce,
      request.command,
    ]);
  }
  if (request.command === "poll-commands") {
    return JSON.stringify([
      request.protocolVersion,
      request.requestId,
      request.deviceId,
      request.tenantId,
      request.issuedAt,
      request.expiresAt,
      request.nonce,
      request.command,
    ]);
  }
  if (request.command === "register-project") {
    return JSON.stringify([
      request.protocolVersion,
      request.requestId,
      request.deviceId,
      request.tenantId,
      request.issuedAt,
      request.expiresAt,
      request.nonce,
      request.command,
      request.displayName,
    ]);
  }
  if (request.command === "discover-registered-project") {
    return JSON.stringify([
      request.protocolVersion,
      request.requestId,
      request.deviceId,
      request.projectId,
      request.grantId,
      request.issuedAt,
      request.expiresAt,
      request.nonce,
      request.command,
    ]);
  }
  return JSON.stringify([
    request.protocolVersion,
    request.requestId,
    request.deviceId,
    request.commandId,
    request.projectId,
    request.grantId,
    request.issuedAt,
    request.expiresAt,
    request.nonce,
    request.command,
    request.outcome,
  ]);
}

/** Sign a validated v2 request using the device's private Ed25519 key. */
export function signUnrealBridgeRequest(
  request: UnrealBridgeV2Request,
  privateKeyPem: string,
): UnrealBridgeSignedRequest {
  if (typeof privateKeyPem !== "string" || !privateKeyPem.includes("PRIVATE KEY")) {
    throw new TypeError("An Ed25519 private key in PEM format is required.");
  }
  const privateKey = createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new TypeError("The Unreal bridge device key must use Ed25519.");
  }
  const signature = sign(null, Buffer.from(canonicalPayload(request), "utf8"), privateKey)
    .toString("base64url");
  return { request, signature };
}

/**
 * Authenticate and atomically consume a request nonce before dispatch.
 * This does not check whether the device is paired or its project/grant is
 * active. Those authorization checks must run after signature verification.
 */
export async function verifyUnrealBridgeSignedRequest(
  value: unknown,
  publicKeyPem: string,
  consumeNonce: ConsumeUnrealBridgeNonce,
  now = Date.now(),
): Promise<VerifyUnrealBridgeSignedRequestResult> {
  if (
    typeof value !== "object" || value === null || Array.isArray(value) ||
    Object.keys(value).length !== 2 ||
    !("request" in value) || !("signature" in value) ||
    typeof value.signature !== "string" || !SIGNATURE_PATTERN.test(value.signature)
  ) {
    return { ok: false, reason: "invalid_envelope" };
  }

  const serialized = JSON.stringify(value.request);
  if (typeof serialized !== "string") return { ok: false, reason: "invalid_envelope" };
  const parsed = parseUnrealBridgeV2Request(serialized, now);
  if (!parsed.ok) return { ok: false, reason: "invalid_envelope" };

  let publicKey;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch {
    return { ok: false, reason: "invalid_public_key" };
  }
  if (publicKey.asymmetricKeyType !== "ed25519") {
    return { ok: false, reason: "invalid_public_key" };
  }

  const signatureBytes = Buffer.from(value.signature, "base64url");
  if (signatureBytes.byteLength !== 64 || signatureBytes.toString("base64url") !== value.signature) {
    return { ok: false, reason: "invalid_signature" };
  }
  let valid = false;
  try {
    valid = verify(
      null,
      Buffer.from(canonicalPayload(parsed.request), "utf8"),
      publicKey,
      signatureBytes,
    );
  } catch {
    return { ok: false, reason: "invalid_signature" };
  }
  if (!valid) return { ok: false, reason: "invalid_signature" };

  try {
    const claimed = await consumeNonce({
      deviceId: parsed.request.deviceId,
      nonce: parsed.request.nonce,
      expiresAt: parsed.request.expiresAt,
    });
    if (!claimed) return { ok: false, reason: "replayed_request" };
  } catch {
    return { ok: false, reason: "replay_store_unavailable" };
  }

  return { ok: true, request: parsed.request };
}
