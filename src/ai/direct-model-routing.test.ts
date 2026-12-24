import { describe, expect, it } from "vitest";
import {
  createDirectAgentModelSelection,
  isDirectModelRoutingEnabled,
  resolveAgentModelRoutingMode,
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
      id: "openai/gpt-6.3-astra",
      provider: "openai.responses",
      modelId: "gpt-6.3-astra",
      contextWindow: 1_050_000,
    },
    {
      id: "openai/gpt-6.2-sol",
      provider: "openai.responses",
      modelId: "gpt-6.2-sol",
      contextWindow: 1_050_000,
    },
    {
      id: "openai/gpt-6.1-terra",
      provider: "openai.responses",
      modelId: "gpt-6.1-terra",
      contextWindow: 1_050_000,
    },
    {
      id: "openai/gpt-6-luna",
      provider: "openai.responses",
      modelId: "gpt-6-luna",
      contextWindow: 1_050_000,
    },
    {
      id: "anthropic/claude-sonnet-5.5",
      provider: "anthropic.messages",
      modelId: "claude-sonnet-5-5",
      contextWindow: 1_000_000,
    },
    {
      id: "anthropic/claude-sonnet-5.6",
      provider: "anthropic.messages",
      modelId: "claude-sonnet-5-6",
      contextWindow: 1_000_000,
    },
  ] as const)("creates the reviewed direct model for $id", ({ id, provider, modelId, contextWindow }) => {
    const selection = createDirectAgentModelSelection(id);
    expect(selection.model.provider).toBe(provider);
    expect(selection.model.modelId).toBe(modelId);
    expect(selection.modelContextWindowTokens).toBe(contextWindow);
  });

  it("rejects model IDs outside the runtime allowlist", () => {
    expect(() =>
      createDirectAgentModelSelection("openai/unknown" as Parameters<typeof createDirectAgentModelSelection>[0]),
    ).toThrow(/reviewed provider allowlist/);
  });

  it("enables direct routing only for the explicit direct setting", () => {
    expect(isDirectModelRoutingEnabled("direct")).toBe(true);
    expect(isDirectModelRoutingEnabled("gateway")).toBe(false);
    expect(isDirectModelRoutingEnabled("")).toBe(false);
    expect(isDirectModelRoutingEnabled("true")).toBe(false);
  });

  it("requires an explicit local, direct, or gateway routing mode", () => {
    expect(resolveAgentModelRoutingMode("local")).toBe("local");
    expect(resolveAgentModelRoutingMode("direct")).toBe("direct");
    expect(resolveAgentModelRoutingMode("gateway")).toBe("gateway");
    expect(resolveAgentModelRoutingMode("open-weight")).toBe("open-weight");
    expect(() => resolveAgentModelRoutingMode(undefined)).toThrow(/not configured/);
    expect(() => resolveAgentModelRoutingMode("")).toThrow(/not configured/);
    expect(() => resolveAgentModelRoutingMode("automatic")).toThrow(/not configured/);
  });
});
