export const UNREAL_BRIDGE_PROTOCOL_VERSION = 1 as const;
export const MAX_UNREAL_BRIDGE_REQUEST_BYTES = 16 * 1024;

export type UnrealBridgeRequest =
  | {
      readonly protocolVersion: typeof UNREAL_BRIDGE_PROTOCOL_VERSION;
      readonly requestId: string;
      readonly command: "capabilities";
    }
  | {
      readonly protocolVersion: typeof UNREAL_BRIDGE_PROTOCOL_VERSION;
      readonly requestId: string;
      readonly command: "discover-project";
      readonly projectPath: string;
    };

export type UnrealBridgeRequestParseResult =
  | { readonly ok: true; readonly request: UnrealBridgeRequest }
  | {
      readonly ok: false;
      readonly reason:
        | "request_too_large"
        | "invalid_json"
        | "invalid_request"
        | "unsupported_protocol"
        | "unsupported_command"
        | "invalid_request_id"
        | "invalid_project_path";
      readonly message: string;
    };

const REQUEST_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeProjectPath(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 500 ||
    value !== value.trim() ||
    value.startsWith("/") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    /^[a-zA-Z]:/.test(value)
  ) {
    return false;
  }

  const segments = value.split("/");
  return (
    segments.every((segment) =>
      segment.length > 0 &&
      segment !== "." &&
      segment !== ".." &&
      !segment.includes(":") &&
      !/[. ]$/.test(segment) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\..*)?$/i.test(segment),
    ) &&
    value.toLowerCase().endsWith(".uproject")
  );
}

/**
 * Parse the deliberately small, versioned request envelope used by the future
 * authenticated local Unreal bridge.
 *
 * This is input validation only, not authentication, authorization, transport,
 * filesystem scoping, or process isolation. The bridge must independently bind
 * each request to an authenticated client and a user-approved project root.
 */
export function parseUnrealBridgeRequest(
  raw: string,
): UnrealBridgeRequestParseResult {
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > MAX_UNREAL_BRIDGE_REQUEST_BYTES) {
    return {
      ok: false,
      reason: "request_too_large",
      message: "The Unreal bridge request exceeds the size limit.",
    };
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      reason: "invalid_json",
      message: "The Unreal bridge request is not valid JSON.",
    };
  }

  if (!isRecord(value)) {
    return {
      ok: false,
      reason: "invalid_request",
      message: "The Unreal bridge request must be a JSON object.",
    };
  }

  if (value.protocolVersion !== UNREAL_BRIDGE_PROTOCOL_VERSION) {
    return {
      ok: false,
      reason: "unsupported_protocol",
      message: "The Unreal bridge protocol version is not supported.",
    };
  }

  if (typeof value.requestId !== "string" || !REQUEST_ID_PATTERN.test(value.requestId)) {
    return {
      ok: false,
      reason: "invalid_request_id",
      message: "The Unreal bridge request ID must be a UUID.",
    };
  }

  if (value.command === "capabilities") {
    if (Object.keys(value).some((key) =>
      !["protocolVersion", "requestId", "command"].includes(key),
    )) {
      return {
        ok: false,
        reason: "invalid_request",
        message: "The Unreal capabilities request contains unsupported fields.",
      };
    }
    return {
      ok: true,
      request: {
        protocolVersion: UNREAL_BRIDGE_PROTOCOL_VERSION,
        requestId: value.requestId,
        command: "capabilities",
      },
    };
  }

  if (value.command === "discover-project") {
    if (Object.keys(value).some((key) =>
      !["protocolVersion", "requestId", "command", "projectPath"].includes(key),
    )) {
      return {
        ok: false,
        reason: "invalid_request",
        message: "The Unreal project discovery request contains unsupported fields.",
      };
    }
    if (!safeProjectPath(value.projectPath)) {
      return {
        ok: false,
        reason: "invalid_project_path",
        message: "The project descriptor must be a safe project-relative .uproject path.",
      };
    }
    return {
      ok: true,
      request: {
        protocolVersion: UNREAL_BRIDGE_PROTOCOL_VERSION,
        requestId: value.requestId,
        command: "discover-project",
        projectPath: value.projectPath,
      },
    };
  }

  return {
    ok: false,
    reason: "unsupported_command",
    message: "The Unreal bridge command is not supported.",
  };
}
