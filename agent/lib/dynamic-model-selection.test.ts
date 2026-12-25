import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createOpenWeightAgentModelSelection: vi.fn(() => ({
    model: {} as never,
    modelContextWindowTokens: 32_000,
  })),
}));

vi.mock("../../src/ai/open-weight-model-provider.js", () => ({
  createOpenWeightAgentModelSelection: mocks.createOpenWeightAgentModelSelection,
}));

vi.mock("./mock-model.js", () => ({
  MOCK_MODELS: false,
  SCRIPTED_MODEL: {},
}));

import { resolveAgentModelSelection } from "./dynamic-model-selection.js";

const context = {
  session: { auth: { initiator: { attributes: { modelId: "openai/gpt-5.4-mini" } } } },
};

describe("central paid-model routing gate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    mocks.createOpenWeightAgentModelSelection.mockClear();
  });

  it.each(["direct", "gateway", "open-weight"])(
    "rejects %s routing while paid entitlement is unavailable",
    async (routingMode) => {
      vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", routingMode);
      vi.stubEnv("ED_OPEN_WEIGHT_MODEL_ENABLED", "true");
      vi.stubEnv("ED_OPEN_WEIGHT_OPENROUTER_API_KEY", "test-key");

      await expect(resolveAgentModelSelection(context)).rejects.toThrow(
        "Paid hosted models are unavailable until an active subscription is verified.",
      );
      expect(mocks.createOpenWeightAgentModelSelection).not.toHaveBeenCalled();
    },
  );
});
