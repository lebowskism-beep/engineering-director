import { describe, expect, it } from "vitest";
import {
  mobileSessionStorageKey,
  mobileVoiceTranscriptStorageKey,
} from "./session-storage.js";

describe("native session storage isolation", () => {
  it("partitions active session pointers by tenant and workspace", () => {
    const first = mobileSessionStorageKey("tenant-a", "workspace-a");
    expect(mobileSessionStorageKey("tenant-a", "workspace-a")).toBe(first);
    expect(mobileSessionStorageKey("tenant-b", "workspace-a")).not.toBe(first);
    expect(mobileSessionStorageKey("tenant-a", "workspace-b")).not.toBe(first);
  });

  it("partitions voice transcript drafts and saved sessions by tenant and workspace", () => {
    const first = mobileVoiceTranscriptStorageKey("tenant-a", "workspace-a", "draft");
    expect(mobileVoiceTranscriptStorageKey("tenant-a", "workspace-a", "draft")).toBe(first);
    expect(mobileVoiceTranscriptStorageKey("tenant-b", "workspace-a", "draft")).not.toBe(first);
    expect(mobileVoiceTranscriptStorageKey("tenant-a", "workspace-b", "draft")).not.toBe(first);
    expect(mobileVoiceTranscriptStorageKey("tenant-a", "workspace-a", "session-1")).not.toBe(first);
  });

  it("uses only Android SecureStore-compatible key characters", () => {
    const keys = [
      mobileSessionStorageKey("tenant:a", "workspace/a"),
      mobileVoiceTranscriptStorageKey("tenant:a", "workspace/a", "draft/session"),
    ];
    for (const key of keys) {
      expect(key).toMatch(/^[A-Za-z0-9._-]+$/);
      expect(key).not.toContain(":");
      expect(key).not.toContain("%");
    }
  });

  it("encodes scope values without collisions and rejects invalid identifiers", () => {
    expect(mobileSessionStorageKey("tenant:a", "workspace/a"))
      .not.toBe(mobileSessionStorageKey("tenant", "a.workspace/a"));
    expect(() => mobileSessionStorageKey("", "workspace")).toThrow("tenant");
    expect(() => mobileVoiceTranscriptStorageKey("tenant", "workspace", "bad\\nkey")).toThrow("transcript");
  });
});
