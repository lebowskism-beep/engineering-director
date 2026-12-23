import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { parseUnrealBridgeRequest, type UnrealBridgeRequest } from "./bridge-protocol.js";

export const UNREAL_BRIDGE_AUTH_MAX_TTL_MS = 60_000;
export const UNREAL_BRIDGE_AUTH_CLOCK_SKEW_MS = 30_000;
const DEVICE_SECRET_BYTES = 32;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface UnrealBridgeAuthenticatedEnvelope {
  readonly protocolVersion: 1;
  readonly deviceId: string;
  readonly projectId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly nonce: string;
  readonly request: UnrealBridgeRequest;
  readonly signature: string;
}

export interface UnrealBridgeNonceClaim {
  readonly deviceId: string;
  readonly nonce: string;
  readonly expiresAt: number;
}

/**
 * Must atomically claim a nonce in durable storage. Return false when already
 * claimed. Throwing fails closed. A process-local Set is not sufficient because
 * it loses replay history on restart and does not coordinate multiple workers.
 */
export type ConsumeUnrealBridgeNonce = (claim: UnrealBridgeNonceClaim) => Promise<boolean>;

export type VerifyUnrealBridgeEnvelopeResult =
  | { readonly ok: true; readonly deviceId: string; readonly projectId: string; readonly request: UnrealBridgeRequest }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid_envelope"
        | "invalid_secret"
        | "invalid_signature"
        | "request_expired"
        | "request_too_far_in_future"
        | "request_ttl_exceeded"
        | "replayed_request"
        | "replay_store_unavailable";
    };

/** Generate a high-entropy per-device secret. Store it in the OS credential store. */
export function createUnrealBridgeDeviceSecret(): Buffer {
  return randomBytes(DEVICE_SECRET_BYTES);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalPayload(envelope: Omit<UnrealBridgeAuthenticatedEnvelope, "signature">): string {
  // Fixed field order prevents alternate JSON representations from changing the
  // signed meaning. The request parser separately rejects unknown request fields.
  return JSON.stringify([
    envelope.protocolVersion,
    envelope.deviceId,
    envelope.projectId,
    envelope.issuedAt,
    envelope.expiresAt,
    envelope.nonce,
    envelope.request,
  ]);
}

function signPayload(payload: string, secret: Buffer): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("base64url");
}

/** Sign a typed request using the device secret held by the local companion. */
export function signUnrealBridgeEnvelope(
  input: Omit<UnrealBridgeAuthenticatedEnvelope, "signature">,
  secret: Buffer,
): UnrealBridgeAuthenticatedEnvelope {
  if (!Buffer.isBuffer(secret) || secret.byteLength !== DEVICE_SECRET_BYTES) {
    throw new TypeError("Unreal bridge device secrets must contain exactly 32 bytes.");
  }
  return { ...input, signature: signPayload(canonicalPayload(input), secret) };
}

/**
 * Authenticate a request and atomically consume its nonce before dispatch.
 * Authentication alone does not grant project access: callers must still check
 * that deviceId is paired and projectId is registered/granted for that device.
 */
export async function verifyUnrealBridgeEnvelope(
  value: unknown,
  secret: Buffer,
  consumeNonce: ConsumeUnrealBridgeNonce,
  now = Date.now(),
): Promise<VerifyUnrealBridgeEnvelopeResult> {
  if (!Buffer.isBuffer(secret) || secret.byteLength !== DEVICE_SECRET_BYTES) {
    return { ok: false, reason: "invalid_secret" };
  }
  if (!isRecord(value) || Object.keys(value).length !== 8 ||
      !["protocolVersion", "deviceId", "projectId", "issuedAt", "expiresAt", "nonce", "request", "signature"].every((key) => key in value) ||
      value.protocolVersion !== 1 ||
      typeof value.deviceId !== "string" || !UUID_PATTERN.test(value.deviceId) ||
      typeof value.projectId !== "string" || !UUID_PATTERN.test(value.projectId) ||
      typeof value.issuedAt !== "number" || !Number.isSafeInteger(value.issuedAt) ||
      typeof value.expiresAt !== "number" || !Number.isSafeInteger(value.expiresAt) ||
      typeof value.nonce !== "string" || !NONCE_PATTERN.test(value.nonce) ||
      typeof value.signature !== "string" || !SIGNATURE_PATTERN.test(value.signature) ||
      !Number.isSafeInteger(now)) {
    return { ok: false, reason: "invalid_envelope" };
  }

  const serializedRequest = JSON.stringify(value.request);
  if (typeof serializedRequest !== "string") return { ok: false, reason: "invalid_envelope" };
  const parsedRequest = parseUnrealBridgeRequest(serializedRequest);
  if (!parsedRequest.ok) return { ok: false, reason: "invalid_envelope" };

  if (value.issuedAt > now + UNREAL_BRIDGE_AUTH_CLOCK_SKEW_MS) {
    return { ok: false, reason: "request_too_far_in_future" };
  }
  if (value.expiresAt <= now || value.expiresAt <= value.issuedAt) {
    return { ok: false, reason: "request_expired" };
  }
  if (value.expiresAt - value.issuedAt > UNREAL_BRIDGE_AUTH_MAX_TTL_MS) {
    return { ok: false, reason: "request_ttl_exceeded" };
  }

  const unsigned: Omit<UnrealBridgeAuthenticatedEnvelope, "signature"> = {
    protocolVersion: 1,
    deviceId: value.deviceId,
    projectId: value.projectId,
    issuedAt: value.issuedAt,
    expiresAt: value.expiresAt,
    nonce: value.nonce,
    request: parsedRequest.request,
  };
  const expected = Buffer.from(signPayload(canonicalPayload(unsigned), secret), "base64url");
  const received = Buffer.from(value.signature, "base64url");
  if (expected.byteLength !== received.byteLength || !timingSafeEqual(expected, received)) {
    return { ok: false, reason: "invalid_signature" };
  }

  try {
    const claimed = await consumeNonce({
      deviceId: value.deviceId,
      nonce: value.nonce,
      expiresAt: value.expiresAt,
    });
    if (!claimed) return { ok: false, reason: "replayed_request" };
  } catch {
    return { ok: false, reason: "replay_store_unavailable" };
  }

  return {
    ok: true,
    deviceId: value.deviceId,
    projectId: value.projectId,
    request: parsedRequest.request,
  };
}
