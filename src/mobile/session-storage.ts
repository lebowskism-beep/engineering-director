const ACTIVE_SESSION_PREFIX = "engineering-director.android.active-session.v2";
const VOICE_TRANSCRIPT_PREFIX = "engineering-director.android.voice-transcript.v2";

function encodeScopePart(value: string, label: string): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 512 ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new Error(`The mobile ${label} storage scope is invalid.`);
  }

  // Android Expo SecureStore keys are restricted to [A-Za-z0-9._-].
  // Hex-encode UTF-8 bytes so arbitrary scope IDs remain reversible and
  // cannot introduce separators or unsupported characters into the key.
  return Array.from(new TextEncoder().encode(value), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function mobileSessionStorageKey(tenantId: string, workspaceId: string): string {
  return [
    ACTIVE_SESSION_PREFIX,
    encodeScopePart(tenantId, "tenant"),
    encodeScopePart(workspaceId, "workspace"),
  ].join(".");
}

export function mobileVoiceTranscriptStorageKey(
  tenantId: string,
  workspaceId: string,
  scope: string,
): string {
  return [
    VOICE_TRANSCRIPT_PREFIX,
    encodeScopePart(tenantId, "tenant"),
    encodeScopePart(workspaceId, "workspace"),
    encodeScopePart(scope, "transcript"),
  ].join(".");
}
