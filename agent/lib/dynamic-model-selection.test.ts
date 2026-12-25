import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAgentModelRoutingMode } from "./direct-models.js";
const mocks = vi.hoisted(() => ({
  createGroqAgentModelSelection: vi.fn((modelId: string) => ({ model: { modelId } as never, modelContextWindowTokens: 6_000 })),
}));
vi.mock("../../src/ai/groq-model-provider.js", () => ({ createGroqAgentModelSelection: mocks.createGroqAgentModelSelection }));
vi.mock("./mock-model.js", () => ({ MOCK_MODELS: false, SCRIPTED_MODEL: {} }));
import { resolveAgentModelSelection } from "./dynamic-model-selection.js";

describe("hosted and paid model routing", () => {
  afterEach(() => { vi.unstubAllEnvs(); mocks.createGroqAgentModelSelection.mockClear(); });
  it.each(["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"])(
    "blocks %s until durable Groq quota reservations are installed", async (modelId) => {
      vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
      await expect(resolveAgentModelSelection({ session: { auth: { initiator: { attributes: { modelId } } } } }))
        .rejects.toThrow("durable free-plan quota reservations are installed");
      expect(mocks.createGroqAgentModelSelection).not.toHaveBeenCalled();
    },
  );
  it("retires stale Nemotron preferences without routing to OpenRouter", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
    await expect(resolveAgentModelSelection({ session: { auth: { initiator: { attributes: { modelId: "nvidia/nemotron-3.5-lightning:free" } } } } }))
      .rejects.toThrow("durable free-plan quota reservations are installed");
    expect(mocks.createGroqAgentModelSelection).not.toHaveBeenCalled();
  });
  it.each(["direct", "gateway"])("rejects %s routing while paid entitlement is unavailable", async (routingMode) => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", routingMode);
    await expect(resolveAgentModelSelection({ session: { auth: { initiator: { attributes: { modelId: "openai/gpt-oss-120b" } } } } }))
      .rejects.toThrow("Paid hosted models are unavailable until an active subscription is verified.");
    expect(mocks.createGroqAgentModelSelection).not.toHaveBeenCalled();
  });
  it("rejects the retired OpenRouter routing mode", () => {
    expect(() => resolveAgentModelRoutingMode("openrouter")).toThrow("Agent model routing is not configured.");
  });
});
