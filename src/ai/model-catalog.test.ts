import { describe, expect, it } from "vitest";
import {
  AGENT_MODELS,
  DEFAULT_AGENT_MODEL,
  getAgentModelLabel,
  isSupportedAgentModel,
} from "./model-catalog.js";

describe("agent model catalog", () => {
  it("has a supported default and only exposes the reviewed providers", () => {
    expect(isSupportedAgentModel(DEFAULT_AGENT_MODEL)).toBe(true);
    expect(AGENT_MODELS.map((model) => model.provider)).toEqual(["OpenAI", "Anthropic"]);
    expect(AGENT_MODELS.every((model) => model.id.includes("/"))).toBe(true);
  });

  it("rejects unknown and malformed model IDs", () => {
    expect(isSupportedAgentModel("openai/unknown")).toBe(false);
    expect(isSupportedAgentModel("anthropic/claude-fable-5.2-batch")).toBe(false);
    expect(isSupportedAgentModel(null)).toBe(false);
    expect(getAgentModelLabel("unknown/model")).toBe("Unknown model");
  });
});
