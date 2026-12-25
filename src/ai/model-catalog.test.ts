import { describe, expect, it } from "vitest";
import {
  AGENT_MODELS,
  DEFAULT_AGENT_MODEL,
  NEMOTRON_AGENT_MODEL_ID,
  FREE_AGENT_MODELS,
  getAgentModelLabel,
  isSupportedAgentModel,
} from "./model-catalog.js";

describe("agent model catalog", () => {
  it("has a supported default and only exposes the reviewed providers", () => {
    expect(isSupportedAgentModel(DEFAULT_AGENT_MODEL)).toBe(true);
    expect(DEFAULT_AGENT_MODEL).toBe("openai/gpt-oss-120b");
    expect(FREE_AGENT_MODELS).toHaveLength(2);
    expect(FREE_AGENT_MODELS[0]).toMatchObject({ id: DEFAULT_AGENT_MODEL, provider: "Groq", billing: "free-api" });
    expect(FREE_AGENT_MODELS[1]).toMatchObject({ id: NEMOTRON_AGENT_MODEL_ID, provider: "NVIDIA via OpenRouter", billing: "free-api" });
    expect(isSupportedAgentModel(NEMOTRON_AGENT_MODEL_ID)).toBe(true);
    expect(new Set(AGENT_MODELS.map((model) => model.id)).size).toBe(AGENT_MODELS.length);
    expect(AGENT_MODELS.map((model) => model.provider)).toEqual([
      "OpenAI", "OpenAI", "OpenAI", "OpenAI", "OpenAI", "OpenAI", "Anthropic", "Anthropic",
    ]);
    expect(AGENT_MODELS.map((model) => model.id)).toEqual([
      "openai/gpt-5.4-mini",
      "openai/gpt-5.5",
      "openai/gpt-6.3-astra",
      "openai/gpt-6.2-sol",
      "openai/gpt-6.1-terra",
      "openai/gpt-6-luna",
      "anthropic/claude-sonnet-5.5",
      "anthropic/claude-sonnet-5.6",
    ]);
    expect(AGENT_MODELS.every((model) => model.id.includes("/"))).toBe(true);
    expect(AGENT_MODELS.every((model) => model.billing === "paid-api")).toBe(true);
  });

  it("rejects unknown and malformed model IDs", () => {
    expect(isSupportedAgentModel("openai/unknown")).toBe(false);
    expect(isSupportedAgentModel("anthropic/claude-sonnet-5.6-batch")).toBe(false);
    expect(isSupportedAgentModel("openai/gpt-5.6-luna")).toBe(false);
    expect(isSupportedAgentModel("anthropic/claude-fable-5.2")).toBe(false);
    expect(isSupportedAgentModel(null)).toBe(false);
    expect(getAgentModelLabel("unknown/model")).toBe("Unknown model");
  });
});
