import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  parseUnrealBridgeV2Request,
  type UnrealBridgeV2Request,
} from "./bridge-protocol-v2.js";

const DEVICE_SECRET_BYTES = 32;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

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
 * claimed. A process-local Set is insufficient: it loses replay history on
 * restart and cannot coordinate multiple bridge workers.
 */
export type ConsumeUnrealBridgeNonce = (claim: UnrealBridgeNonceClaim) => Promise<boolean>;

export type VerifyUnrealBridgeSignedRequestResult =
  | { readonly ok: true; readonly request: UnrealBridgeV2Request }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid_envelope"
        | "invalid_secret"
        | "invalid_signature"
        | "replayed_request"
        | "replay_store_unavailable";
    };

/** Generate a high-entropy per-device secret. Store it in the OS credential store. */
export function createUnrealBridgeDeviceSecret(): Buffer {
  return randomBytes(DEVICE_SECRET_BYTES);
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

function signPayload(payload: string, secret: Buffer): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("base64url");
}

/** Sign a validated v2 request using the device secret held by the companion. */
export function signUnrealBridgeRequest(
  request: UnrealBridgeV2Request,
  secret: Buffer,
): UnrealBridgeSignedRequest {
  if (!Buffer.isBuffer(secret) || secret.byteLength !== DEVICE_SECRET_BYTES) {
    throw new TypeError("Unreal bridge device secrets must contain exactly 32 bytes.");
  }
  return { request, signature: signPayload(canonicalPayload(request), secret) };
}

/**
 * Authenticate and atomically consume a request nonce before dispatch.
 * This does not check whether the device is paired or its project/grant is
 * active. Those authorization checks must run after signature verification.
 */
export async function verifyUnrealBridgeSignedRequest(
  value: unknown,
  secret: Buffer,
  consumeNonce: ConsumeUnrealBridgeNonce,
  now = Date.now(),
): Promise<VerifyUnrealBridgeSignedRequestResult> {
  if (!Buffer.isBuffer(secret) || secret.byteLength !== DEVICE_SECRET_BYTES) {
    return { ok: false, reason: "invalid_secret" };
  }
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

  const expected = Buffer.from(signPayload(canonicalPayload(parsed.request), secret), "base64url");
  const received = Buffer.from(value.signature, "base64url");
  if (expected.byteLength !== received.byteLength || !timingSafeEqual(expected, received)) {
    return { ok: false, reason: "invalid_signature" };
  }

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
