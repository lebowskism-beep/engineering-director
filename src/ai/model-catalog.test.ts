import { describe, expect, it } from "vitest";
import { AGENT_MODELS, DEFAULT_AGENT_MODEL, FREE_AGENT_MODELS, GROQ_FREE_PLAN_QUOTA, GROQ_SPECIALIZED_MODELS, PROVIDER_POOL_MODELS, getAgentModelDisclosure, getAgentModelLabel, isFreeAgentModel, isSupportedAgentModel } from "./model-catalog.js";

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
    expect(GROQ_SPECIALIZED_MODELS).toHaveLength(1);
    expect(GROQ_SPECIALIZED_MODELS[0]?.id).toBe("openai/gpt-oss-safeguard-20b");
    expect(GROQ_SPECIALIZED_MODELS[0]?.label).toContain("safety-specialized");
    expect(GROQ_SPECIALIZED_MODELS[0]?.quota).toEqual({ requestsPerMinute: 3, requestsPerDay: 100, tokensPerMinute: 2_000, tokensPerDay: 200_000 });
    expect(isFreeAgentModel("openai/gpt-oss-safeguard-20b")).toBe(false);
    expect(getAgentModelLabel("openai/gpt-oss-safeguard-20b")).toContain("safety-specialized");
    expect(PROVIDER_POOL_MODELS.map((model) => model.id)).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
      "nvidia/nemotron-3.5-lightning-30b-a3b",
      "@cf/google/gemma-4-26b-a4b-it",
    ]);
    expect(getAgentModelDisclosure("gemini-3.5-flash-lite")).toContain("improve Google products");
    expect(getAgentModelDisclosure("nvidia/nemotron-3.5-lightning-30b-a3b")).toContain("internal testing/evaluation only");
    expect(getAgentModelDisclosure("@cf/google/gemma-4-26b-a4b-it")).toContain("10,000 Neurons/day");
    expect(getAgentModelLabel("unknown/model")).toBe("Unknown model");
  });
  it("rejects unknown and malformed model IDs", () => {
    expect(isSupportedAgentModel("openai/unknown")).toBe(false);
    expect(isSupportedAgentModel("anthropic/claude-sonnet-5.6-batch")).toBe(false);
    expect(isSupportedAgentModel("openai/gpt-5.6-luna")).toBe(false);
    expect(isSupportedAgentModel(null)).toBe(false);
  });
});
