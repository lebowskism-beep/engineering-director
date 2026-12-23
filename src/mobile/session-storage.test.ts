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

  it("encodes scope values and rejects empty or control-character identifiers", () => {
    expect(mobileSessionStorageKey("tenant:a", "workspace/a")).toContain("tenant%3Aa");
    expect(() => mobileSessionStorageKey("", "workspace")).toThrow("tenant");
    expect(() => mobileVoiceTranscriptStorageKey("tenant", "workspace", "bad\nkey")).toThrow("transcript");
  });
});
