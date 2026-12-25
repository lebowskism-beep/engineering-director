import { describe, expect, it } from "vitest";
import { isLiveVoiceId, LIVE_VOICE_CATALOG } from "./voice-catalog.js";

describe("GPT-Live voice catalogue", () => {
  it("contains unique, provider-supported voice IDs and the default voice", () => {
    const ids = LIVE_VOICE_CATALOG.map((voice) => voice.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(isLiveVoiceId("marin")).toBe(true);
    expect(ids).toContain("aabha");
    expect(ids).toContain("yomna");
    expect(ids).toContain("tanyang");
    expect(ids).toContain("willow");
  });

  it("rejects arbitrary voice names", () => {
    expect(isLiveVoiceId("not-a-real-voice")).toBe(false);
    expect(isLiveVoiceId(null)).toBe(false);
    expect(isLiveVoiceId(42)).toBe(false);
  });
});
