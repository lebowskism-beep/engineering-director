import { describe, expect, it } from "vitest";
import { isHostedVoiceAvailable, resolveVoiceExecutionMode } from "./voice-mode.js";

describe("voice execution mode", () => {
  it("defaults to off unless an explicit mode is selected", () => {
    expect(resolveVoiceExecutionMode({})).toBe("off");
    expect(resolveVoiceExecutionMode({ ENGINEERING_DIRECTOR_VOICE_ENABLED: "true", OPENAI_API_KEY: "key" })).toBe("off");
  });

  it("recognizes local mode without treating it as hosted-provider consent", () => {
    const environment = {
      ENGINEERING_DIRECTOR_VOICE_MODE: "local",
      ENGINEERING_DIRECTOR_VOICE_ENABLED: "true",
      OPENAI_API_KEY: "key",
    };
    expect(resolveVoiceExecutionMode(environment)).toBe("local");
    expect(isHostedVoiceAvailable(environment)).toBe(false);
  });

  it("requires explicit hosted mode, feature enablement, and a non-empty API key", () => {
    expect(isHostedVoiceAvailable({
      ENGINEERING_DIRECTOR_VOICE_MODE: "hosted",
      ENGINEERING_DIRECTOR_VOICE_ENABLED: "true",
      OPENAI_API_KEY: "key",
    })).toBe(true);
    expect(isHostedVoiceAvailable({
      ENGINEERING_DIRECTOR_VOICE_MODE: "hosted",
      ENGINEERING_DIRECTOR_VOICE_ENABLED: "false",
      OPENAI_API_KEY: "key",
    })).toBe(false);
    expect(isHostedVoiceAvailable({
      ENGINEERING_DIRECTOR_VOICE_MODE: "hosted",
      ENGINEERING_DIRECTOR_VOICE_ENABLED: "true",
      OPENAI_API_KEY: " ",
    })).toBe(false);
  });

  it("treats unknown mode strings as off", () => {
    expect(resolveVoiceExecutionMode({ ENGINEERING_DIRECTOR_VOICE_MODE: "free-ish" })).toBe("off");
  });
});
