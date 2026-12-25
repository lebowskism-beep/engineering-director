import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAgentModelRoutingMode } from "./direct-models.js";

const mocks = vi.hoisted(() => ({
  createNemotronAgentModelSelection: vi.fn(() => ({ model: {} as never, modelContextWindowTokens: 32_000 })),
  createGroqAgentModelSelection: vi.fn(() => ({
    model: {} as never,
    modelContextWindowTokens: 6_000,
  })),
}));

vi.mock("../../src/ai/nemotron-model-provider.js", () => ({
  createNemotronAgentModelSelection: mocks.createNemotronAgentModelSelection,
}));
vi.mock("../../src/ai/groq-model-provider.js", () => ({
  createGroqAgentModelSelection: mocks.createGroqAgentModelSelection,
}));
vi.mock("./mock-model.js", () => ({
  MOCK_MODELS: false,
  SCRIPTED_MODEL: {},
}));

import { resolveAgentModelSelection } from "./dynamic-model-selection.js";

const defaultContext = {
  session: { auth: { initiator: { attributes: { modelId: "openai/gpt-oss-120b" } } } },
};
const nemotronContext = {
  session: { auth: { initiator: { attributes: { modelId: "nvidia/nemotron-3.5-lightning:free" } } } },
};

describe("hosted and paid model routing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    mocks.createGroqAgentModelSelection.mockClear();
    mocks.createNemotronAgentModelSelection.mockClear();
  });

  it("routes GPT-OSS to Groq in the free hosted mode", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
    const selection = await resolveAgentModelSelection(defaultContext);
    expect(mocks.createGroqAgentModelSelection).toHaveBeenCalledOnce();
    expect(mocks.createNemotronAgentModelSelection).not.toHaveBeenCalled();
    expect(selection).toMatchObject({ modelContextWindowTokens: 6_000 });
  });

  it("routes the selected Nemotron model to OpenRouter without a fallback", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
    const selection = await resolveAgentModelSelection(nemotronContext);
    expect(mocks.createNemotronAgentModelSelection).toHaveBeenCalledOnce();
    expect(mocks.createGroqAgentModelSelection).not.toHaveBeenCalled();
    expect(selection).toMatchObject({ modelContextWindowTokens: 32_000 });
  });

  it.each(["direct", "gateway"])(
    "rejects %s routing while paid entitlement is unavailable",
    async (routingMode) => {
      vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", routingMode);
      await expect(resolveAgentModelSelection(nemotronContext)).rejects.toThrow(
        "Paid hosted models are unavailable until an active subscription is verified.",
      );
      expect(mocks.createGroqAgentModelSelection).not.toHaveBeenCalled();
      expect(mocks.createNemotronAgentModelSelection).not.toHaveBeenCalled();
    },
  );

  it("rejects the retired OpenRouter routing mode", () => {
    expect(() => resolveAgentModelRoutingMode("openrouter")).toThrow(
      "Agent model routing is not configured.",
    );
  });
});
