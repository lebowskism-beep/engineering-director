import { describe, expect, it } from "vitest";
import { AGENT_MODELS, FREE_AGENT_MODELS, GROQ_FREE_PLAN_QUOTA, GROQ_SPECIALIZED_MODELS, PROVIDER_POOL_MODELS, getAgentModelCapabilities, getAgentModelDisclosure, getAgentModelLabel, isFreeAgentModel, isSupportedAgentModel } from "./model-catalog.js";

describe("agent model catalog", () => {
  it("exposes reviewed general-purpose Groq free models with quota metadata", () => {
    expect(isSupportedAgentModel("openai/gpt-oss-120b")).toBe(true);
    expect(isFreeAgentModel("openai/gpt-oss-120b")).toBe(false);
    expect(FREE_AGENT_MODELS.map((model) => model.id)).toEqual(["qwen/qwen3.8-27b"]);
    expect(getAgentModelLabel("openai/gpt-oss-120b")).toContain("fallback only");
    expect(getAgentModelDisclosure("openai/gpt-oss-120b")).toContain("Secondary fallback only");
    expect(FREE_AGENT_MODELS.every((model) => model.provider === "Groq" && model.billing === "free-api" && model.operatingMode === "bounded-sessions")).toBe(true);
    expect(FREE_AGENT_MODELS.every((model) => model.quota === GROQ_FREE_PLAN_QUOTA)).toBe(true);
    expect(getAgentModelCapabilities("qwen/qwen3.8-27b")).toEqual({ contextWindowTokens: 131_072, maxOutputTokens: 16_384, reasoning: true, toolCalling: true, parallelToolCalling: true, vision: true, maxImagesPerRequest: 3, sourceUrl: "https://console.groq.com/docs/model/qwen/qwen3.8-27b", verifiedAt: "2026-12-30" });
    expect(getAgentModelCapabilities("openai/gpt-oss-120b")).toBeNull();
    expect(GROQ_FREE_PLAN_QUOTA).toEqual({ requestsPerMinute: 10, requestsPerDay: 100, tokensPerMinute: 8_000, tokensPerDay: 200_000 });
    expect(isFreeAgentModel("nvidia/nemotron-3.5-lightning:free")).toBe(false);
    expect(isSupportedAgentModel("nvidia/nemotron-3.5-lightning:free")).toBe(false);
    expect(new Set(AGENT_MODELS.map((model) => model.id)).size).toBe(AGENT_MODELS.length);
    expect(AGENT_MODELS.every((model) => model.billing === "paid-api")).toBe(true);
    expect(GROQ_SPECIALIZED_MODELS).toHaveLength(0);
    expect(PROVIDER_POOL_MODELS.map((model) => model.id)).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
      "moonshotai/kimi-k3.1-pro",
      "z-ai/glm-5.3-flash",
      "nvidia/nemotron-3-ultra-550b-a55b",
      "@cf/qwen/qwen3.8-27b",
    ]);
    expect(getAgentModelDisclosure("gemini-3.5-flash-lite")).toContain("Not activated for tool calls yet");
    expect(getAgentModelDisclosure("moonshotai/kimi-k3.1-pro")).toContain("Internal testing/evaluation only");
    expect(getAgentModelDisclosure("@cf/qwen/qwen3.8-27b")).toContain("10,000 Neurons/day");
    expect(getAgentModelLabel("unknown/model")).toBe("Unknown model");
  });
  it("rejects unknown and malformed model IDs", () => {
    expect(isSupportedAgentModel("openai/unknown")).toBe(false);
    expect(isSupportedAgentModel("anthropic/claude-sonnet-5.6-batch")).toBe(false);
    expect(isSupportedAgentModel("openai/gpt-5.6-luna")).toBe(false);
    expect(isSupportedAgentModel(null)).toBe(false);
  });
});
