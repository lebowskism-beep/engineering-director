import type { DatabaseTransactionClient } from "../db/transaction.js";
import {
  consumeUnrealBridgeNonce,
  findActiveUnrealBridgeDeviceIdentity,
  findActiveUnrealBridgeDevicePublicKey,
  hasActiveUnrealBridgeProjectDiscoveryGrant,
  recordUnrealBridgeDeviceSeen,
} from "../db/unreal-bridge.js";
import { isValidTenantId } from "../db/tenant-memberships.js";
import {
  verifyUnrealBridgeSignedRequest,
  type UnrealBridgeSignedRequest,
} from "./bridge-auth.js";
import type { UnrealBridgeV2Request } from "./bridge-protocol-v2.js";

export type UnrealBridgeAuthorizationResult =
  | { readonly ok: true; readonly request: UnrealBridgeV2Request }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid_tenant"
        | "invalid_actor"
        | "invalid_envelope"
        | "device_not_authorized"
        | "invalid_signature"
        | "replayed_request"
        | "grant_denied"
        | "storage_unavailable";
    };

/**
 * Authenticate and authorize a protocol-v2 request inside one database
 * transaction. The transaction must remain open for this entire function so
 * the device/membership/grant share locks and nonce insert form one consistent
 * authorization decision. The caller must dispatch only the returned request.
 */
export async function authorizeUnrealBridgeRequest(
  client: DatabaseTransactionClient,
  tenantId: string,
  userSubject: string,
  value: unknown,
  now = Date.now(),
): Promise<UnrealBridgeAuthorizationResult> {
  if (!isValidTenantId(tenantId)) return { ok: false, reason: "invalid_tenant" };
  if (userSubject.length < 1 || userSubject.length > 255 || /[\u0000-\u001f\u007f]/.test(userSubject)) {
    return { ok: false, reason: "invalid_actor" };
  }
  if (
    typeof value !== "object" || value === null || Array.isArray(value) ||
    !("request" in value) ||
    typeof value.request !== "object" || value.request === null || Array.isArray(value.request) ||
    !("deviceId" in value.request) || typeof value.request.deviceId !== "string"
  ) return { ok: false, reason: "invalid_envelope" };

  try {
    const deviceId = value.request.deviceId;
    const publicKeyPem = await findActiveUnrealBridgeDevicePublicKey(client, tenantId, deviceId, userSubject);
    if (!publicKeyPem) return { ok: false, reason: "device_not_authorized" };

    const verified = await verifyUnrealBridgeSignedRequest(
      value as UnrealBridgeSignedRequest,
      publicKeyPem,
      (claim) => consumeUnrealBridgeNonce(client, claim),
      now,
    );
    if (!verified.ok) {
      if (verified.reason === "invalid_envelope") return { ok: false, reason: "invalid_envelope" };
      if (verified.reason === "invalid_signature" || verified.reason === "invalid_public_key") {
        return { ok: false, reason: "invalid_signature" };
      }
      if (verified.reason === "replayed_request") return { ok: false, reason: "replayed_request" };
      return { ok: false, reason: "storage_unavailable" };
    }

    if (
      (verified.request.command === "register-project" || verified.request.command === "poll-commands") &&
      verified.request.tenantId !== tenantId
    ) {
      return { ok: false, reason: "invalid_tenant" };
    }
    if (
      verified.request.command === "capabilities" ||
      verified.request.command === "register-project" ||
      verified.request.command === "poll-commands"
    ) {
      return { ok: true, request: verified.request };
    }

    const granted = await hasActiveUnrealBridgeProjectDiscoveryGrant(client, {
      tenantId,
      deviceId: verified.request.deviceId,
      projectId: verified.request.projectId,
      grantId: verified.request.grantId,
    });
    if (!granted) return { ok: false, reason: "grant_denied" };

    return { ok: true, request: verified.request };
  } catch {
    return { ok: false, reason: "storage_unavailable" };
  }
}

/**
 * Authorize a native companion using only its paired device key. The device
 * row itself supplies the user/tenant binding; no browser bearer token is
 * required. Call inside one serializable database transaction.
 */
export async function authorizeUnrealBridgeCompanionRequest(
  client: DatabaseTransactionClient,
  tenantId: string,
  value: unknown,
  now = Date.now(),
): Promise<UnrealBridgeAuthorizationResult> {
  if (!isValidTenantId(tenantId)) return { ok: false, reason: "invalid_tenant" };
  if (
    typeof value !== "object" || value === null || Array.isArray(value) ||
    !("request" in value) ||
    typeof value.request !== "object" || value.request === null || Array.isArray(value.request) ||
    !("deviceId" in value.request) || typeof value.request.deviceId !== "string"
  ) return { ok: false, reason: "invalid_envelope" };

  try {
    const identity = await findActiveUnrealBridgeDeviceIdentity(
      client,
      tenantId,
      value.request.deviceId,
    );
    if (!identity) return { ok: false, reason: "device_not_authorized" };

    const verified = await verifyUnrealBridgeSignedRequest(
      value as UnrealBridgeSignedRequest,
      identity.publicKeyPem,
      (claim) => consumeUnrealBridgeNonce(client, claim),
      now,
    );
    if (!verified.ok) {
      if (verified.reason === "invalid_envelope") return { ok: false, reason: "invalid_envelope" };
      if (verified.reason === "invalid_signature" || verified.reason === "invalid_public_key") {
        return { ok: false, reason: "invalid_signature" };
      }
      if (verified.reason === "replayed_request") return { ok: false, reason: "replayed_request" };
      return { ok: false, reason: "storage_unavailable" };
    }

    if ((verified.request.command === "register-project" || verified.request.command === "poll-commands") &&
        verified.request.tenantId !== tenantId) {
      return { ok: false, reason: "invalid_tenant" };
    }

    // Refresh only on tenant-bound heartbeat/registration operations. Grant-scoped
    // result requests hold shared grant/device locks and must not upgrade them.
    if (verified.request.command === "capabilities" || verified.request.command === "register-project" ||
        verified.request.command === "poll-commands") {
      const deviceStillActive = await recordUnrealBridgeDeviceSeen(
        client,
        tenantId,
        verified.request.deviceId,
      );
      if (!deviceStillActive) return { ok: false, reason: "device_not_authorized" };
    }

    if (verified.request.command === "capabilities" || verified.request.command === "register-project" ||
        verified.request.command === "poll-commands") {
      return { ok: true, request: verified.request };
    }

    const granted = await hasActiveUnrealBridgeProjectDiscoveryGrant(client, {
      tenantId,
      deviceId: verified.request.deviceId,
      projectId: verified.request.projectId,
      grantId: verified.request.grantId,
    });
    if (!granted) return { ok: false, reason: "grant_denied" };
    return { ok: true, request: verified.request };
  } catch {
    return { ok: false, reason: "storage_unavailable" };
  }
}

