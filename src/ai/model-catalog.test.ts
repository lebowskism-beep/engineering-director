import { describe, expect, it } from "vitest";
import { AGENT_MODELS, DEFAULT_AGENT_MODEL, FREE_AGENT_MODELS, GROQ_FREE_PLAN_QUOTA, getAgentModelLabel, isFreeAgentModel, isSupportedAgentModel } from "./model-catalog.js";

describe("agent model catalog", () => {
  it("exposes reviewed general-purpose Groq free models with quota metadata", () => {
    expect(isSupportedAgentModel(DEFAULT_AGENT_MODEL)).toBe(true);
    expect(DEFAULT_AGENT_MODEL).toBe("openai/gpt-oss-120b");
    expect(FREE_AGENT_MODELS.map((model) => model.id)).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"]);
    expect(FREE_AGENT_MODELS.every((model) => model.provider === "Groq" && model.billing === "free-api" && model.operatingMode === "bounded-sessions")).toBe(true);
    expect(FREE_AGENT_MODELS.every((model) => model.quota === GROQ_FREE_PLAN_QUOTA)).toBe(true);
    expect(GROQ_FREE_PLAN_QUOTA).toEqual({ requestsPerMinute: 10, requestsPerDay: 100, tokensPerMinute: 8_000, tokensPerDay: 200_000 });
    expect(isFreeAgentModel("nvidia/nemotron-3.5-lightning:free")).toBe(false);
    expect(isSupportedAgentModel("nvidia/nemotron-3.5-lightning:free")).toBe(false);
    expect(new Set(AGENT_MODELS.map((model) => model.id)).size).toBe(AGENT_MODELS.length);
    expect(AGENT_MODELS.every((model) => model.billing === "paid-api")).toBe(true);
    expect(getAgentModelLabel("unknown/model")).toBe("Unknown model");
  });
  it("rejects unknown and malformed model IDs", () => {
    expect(isSupportedAgentModel("openai/unknown")).toBe(false);
    expect(isSupportedAgentModel("anthropic/claude-sonnet-5.6-batch")).toBe(false);
    expect(isSupportedAgentModel("openai/gpt-5.6-luna")).toBe(false);
    expect(isSupportedAgentModel(null)).toBe(false);
  });
});
