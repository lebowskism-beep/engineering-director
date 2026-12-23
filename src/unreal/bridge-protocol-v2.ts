/**
 * Protocol v2 uses registered project IDs rather than remote filesystem paths.
 *
 * This parser validates an authorization envelope's shape and time bounds only.
 * It does NOT authenticate the sender, verify a signature, check grants, or
 * provide replay protection. Those checks belong to the future bridge host.
 */
export const UNREAL_BRIDGE_V2 = 2 as const;
export const MAX_UNREAL_BRIDGE_V2_REQUEST_BYTES = 16 * 1024;
export const MAX_UNREAL_BRIDGE_REQUEST_TTL_MS = 5 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 30 * 1000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export type UnrealBridgeV2Request =
  | {
      readonly protocolVersion: typeof UNREAL_BRIDGE_V2;
      readonly requestId: string;
      readonly deviceId: string;
      readonly issuedAt: number;
      readonly expiresAt: number;
      readonly nonce: string;
      readonly command: "capabilities";
    }
  | {
      readonly protocolVersion: typeof UNREAL_BRIDGE_V2;
      readonly requestId: string;
      readonly deviceId: string;
      readonly tenantId: string;
      readonly issuedAt: number;
      readonly expiresAt: number;
      readonly nonce: string;
      readonly command: "register-project";
      readonly displayName: string;
    }
  | {
      readonly protocolVersion: typeof UNREAL_BRIDGE_V2;
      readonly requestId: string;
      readonly deviceId: string;
      readonly projectId: string;
      readonly grantId: string;
      readonly issuedAt: number;
      readonly expiresAt: number;
      readonly nonce: string;
      readonly command: "discover-registered-project";
    };

export type UnrealBridgeV2ParseResult =
  | { readonly ok: true; readonly request: UnrealBridgeV2Request }
  | {
      readonly ok: false;
      readonly reason:
        | "request_too_large"
        | "invalid_json"
        | "invalid_request"
        | "unsupported_protocol"
        | "invalid_identity"
        | "invalid_auth_envelope"
        | "request_expired"
        | "unsupported_command";
      readonly message: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function validUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function validateTimeWindow(
  issuedAt: unknown,
  expiresAt: unknown,
  now: number,
): "invalid" | "expired" | "valid" {
  if (
    !Number.isSafeInteger(issuedAt) ||
    !Number.isSafeInteger(expiresAt) ||
    typeof issuedAt !== "number" ||
    typeof expiresAt !== "number" ||
    issuedAt > now + MAX_CLOCK_SKEW_MS ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > MAX_UNREAL_BRIDGE_REQUEST_TTL_MS
  ) return "invalid";
  return expiresAt <= now ? "expired" : "valid";
}

export function parseUnrealBridgeV2Request(
  raw: string,
  now = Date.now(),
): UnrealBridgeV2ParseResult {
  if (!Number.isSafeInteger(now) || now < 0) {
    return { ok: false, reason: "invalid_auth_envelope", message: "The verification clock value is invalid." };
  }
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > MAX_UNREAL_BRIDGE_V2_REQUEST_BYTES) {
    return { ok: false, reason: "request_too_large", message: "The Unreal bridge request exceeds the size limit." };
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "invalid_json", message: "The Unreal bridge request is not valid JSON." };
  }
  if (!isRecord(value)) {
    return { ok: false, reason: "invalid_request", message: "The Unreal bridge request must be a JSON object." };
  }
  if (value.protocolVersion !== UNREAL_BRIDGE_V2) {
    return { ok: false, reason: "unsupported_protocol", message: "The Unreal bridge protocol version is not supported." };
  }
  if (!validUuid(value.requestId) || !validUuid(value.deviceId)) {
    return { ok: false, reason: "invalid_identity", message: "The request and device IDs must be UUIDs." };
  }
  if (typeof value.nonce !== "string" || !NONCE_PATTERN.test(value.nonce)) {
    return { ok: false, reason: "invalid_auth_envelope", message: "The request nonce is invalid." };
  }

  const timeStatus = validateTimeWindow(value.issuedAt, value.expiresAt, now);
  if (timeStatus === "invalid") {
    return { ok: false, reason: "invalid_auth_envelope", message: "The request validity window is invalid." };
  }
  if (timeStatus === "expired") {
    return { ok: false, reason: "request_expired", message: "The request has expired." };
  }

  if (value.command === "capabilities") {
    if (!exactKeys(value, [
      "protocolVersion", "requestId", "deviceId", "issuedAt", "expiresAt", "nonce", "command",
    ])) {
      return { ok: false, reason: "invalid_request", message: "The capabilities request contains unsupported fields." };
    }
    return {
      ok: true,
      request: {
        protocolVersion: UNREAL_BRIDGE_V2,
        requestId: value.requestId,
        deviceId: value.deviceId,
        issuedAt: value.issuedAt as number,
        expiresAt: value.expiresAt as number,
        nonce: value.nonce,
        command: "capabilities",
      },
    };
  }

  if (value.command === "register-project") {
    if (!exactKeys(value, [
      "protocolVersion", "requestId", "deviceId", "tenantId", "issuedAt", "expiresAt",
      "nonce", "command", "displayName",
    ])) {
      return { ok: false, reason: "invalid_request", message: "The project registration request contains unsupported fields." };
    }
    if (!validUuid(value.tenantId)) {
      return { ok: false, reason: "invalid_identity", message: "The project registration tenant ID must be a UUID." };
    }
    if (
      typeof value.displayName !== "string" ||
      value.displayName.trim() !== value.displayName ||
      value.displayName.length < 1 ||
      value.displayName.length > 160 ||
      /[\\u0000-\\u001f\\u007f]/.test(value.displayName)
    ) {
      return { ok: false, reason: "invalid_request", message: "The project display name is invalid." };
    }
    return {
      ok: true,
      request: {
        protocolVersion: UNREAL_BRIDGE_V2,
        requestId: value.requestId,
        deviceId: value.deviceId,
        tenantId: value.tenantId,
        issuedAt: value.issuedAt as number,
        expiresAt: value.expiresAt as number,
        nonce: value.nonce,
        command: "register-project",
        displayName: value.displayName,
      },
    };
  }

  if (value.command === "discover-registered-project") {
    if (!exactKeys(value, [
      "protocolVersion", "requestId", "deviceId", "projectId", "grantId",
      "issuedAt", "expiresAt", "nonce", "command",
    ])) {
      return { ok: false, reason: "invalid_request", message: "The project discovery request contains unsupported fields." };
    }
    if (!validUuid(value.projectId) || !validUuid(value.grantId)) {
      return { ok: false, reason: "invalid_identity", message: "The project and grant IDs must be UUIDs." };
    }
    return {
      ok: true,
      request: {
        protocolVersion: UNREAL_BRIDGE_V2,
        requestId: value.requestId,
        deviceId: value.deviceId,
        projectId: value.projectId,
        grantId: value.grantId,
        issuedAt: value.issuedAt as number,
        expiresAt: value.expiresAt as number,
        nonce: value.nonce,
        command: "discover-registered-project",
      },
    };
  }

  return { ok: false, reason: "unsupported_command", message: "The Unreal bridge command is not supported." };
}
