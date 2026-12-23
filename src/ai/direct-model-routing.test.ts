import { describe, expect, it } from "vitest";
import {
  createDirectAgentModelSelection,
  isDirectModelRoutingEnabled,
} from "../../agent/lib/direct-models.js";

describe("direct agent model routing", () => {
  it.each([
    {
      id: "openai/gpt-5.4-mini",
      provider: "openai.responses",
      modelId: "gpt-5.4-mini",
      contextWindow: 400_000,
    },
    {
      id: "openai/gpt-5.5",
      provider: "openai.responses",
      modelId: "gpt-5.5",
      contextWindow: 1_050_000,
    },
    {
      id: "anthropic/claude-sonnet-5.5",
      provider: "anthropic.messages",
      modelId: "claude-sonnet-5.5",
      contextWindow: 1_000_000,
    },
  ] as const)("creates the reviewed direct model for $id", ({ id, provider, modelId, contextWindow }) => {
    const selection = createDirectAgentModelSelection(id);
    expect(selection.model.provider).toBe(provider);
    expect(selection.model.modelId).toBe(modelId);
    expect(selection.modelContextWindowTokens).toBe(contextWindow);
  });

  it("enables direct routing only for the explicit direct setting", () => {
    expect(isDirectModelRoutingEnabled("direct")).toBe(true);
    expect(isDirectModelRoutingEnabled("gateway")).toBe(false);
    expect(isDirectModelRoutingEnabled(undefined)).toBe(false);
    expect(isDirectModelRoutingEnabled("true")).toBe(false);
  });
});
