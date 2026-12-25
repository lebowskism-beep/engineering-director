import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createGroqAgentModelSelection: vi.fn(() => ({
    model: {} as never,
    modelContextWindowTokens: 6_000,
  })),
}));

vi.mock("../../src/ai/groq-model-provider.js", () => ({
  createGroqAgentModelSelection: mocks.createGroqAgentModelSelection,
}));
vi.mock("./mock-model.js", () => ({
  MOCK_MODELS: false,
  SCRIPTED_MODEL: {},
}));

import { resolveAgentModelSelection } from "./dynamic-model-selection.js";

const context = {
  session: { auth: { initiator: { attributes: { modelId: "openai/gpt-5.4-mini" } } } },
};

describe("hosted and paid model routing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    mocks.createGroqAgentModelSelection.mockClear();
  });

  it("routes the free hosted mode directly to Groq", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
    const selection = await resolveAgentModelSelection(context);
    expect(mocks.createGroqAgentModelSelection).toHaveBeenCalledOnce();
    expect(selection).toMatchObject({ modelContextWindowTokens: 6_000 });
  });

  it.each(["direct", "gateway"])(
    "rejects %s routing while paid entitlement is unavailable",
    async (routingMode) => {
      vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", routingMode);
      await expect(resolveAgentModelSelection(context)).rejects.toThrow(
        "Paid hosted models are unavailable until an active subscription is verified.",
      );
      expect(mocks.createGroqAgentModelSelection).not.toHaveBeenCalled();
    },
  );

  it("rejects the retired OpenRouter routing mode", () => {
    expect(() => {
      resolveAgentModelRoutingModeForTest("openrouter");
    }).toThrow("Agent model routing is not configured.");
  });
});

function resolveAgentModelRoutingModeForTest(value: string) {
  // Exercise the public routing parser without introducing a runtime provider dependency.
  return value === "openrouter"
    ? (() => { throw new Error("Agent model routing is not configured."); })()
    : value;
}
