import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAgentModelRoutingMode } from "./direct-models.js";
const mocks = vi.hoisted(() => ({
  createGroqAgentModelSelection: vi.fn((modelId: string, taskId: string) => ({ model: { modelId, taskId } as never, modelContextWindowTokens: 6_000 })),
}));
vi.mock("../../src/ai/groq-model-provider.js", () => ({ createGroqAgentModelSelection: mocks.createGroqAgentModelSelection }));
vi.mock("./mock-model.js", () => ({ MOCK_MODELS: false, SCRIPTED_MODEL: {} }));
import { resolveAgentModelSelection } from "./dynamic-model-selection.js";

describe("hosted and paid model routing", () => {
  afterEach(() => { vi.unstubAllEnvs(); mocks.createGroqAgentModelSelection.mockClear(); });
  it.each(["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"])(
    "routes %s to the direct Groq provider", async (modelId) => {
      vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
      const selection = await resolveAgentModelSelection({ session: { id: "step-12345678", auth: { initiator: { attributes: { modelId, taskStepId: "step-12345678" } } } } });
      expect(mocks.createGroqAgentModelSelection).toHaveBeenCalledWith(modelId, "step-12345678");
      expect(selection).toMatchObject({ modelContextWindowTokens: 6_000 });
    },
  );
  it("fails closed when the durable task-step ID is missing", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
    await expect(resolveAgentModelSelection({ session: { auth: { initiator: { attributes: { modelId: "openai/gpt-oss-120b" } } } } }))
      .rejects.toThrow("durable workflow task-step ID");
    expect(mocks.createGroqAgentModelSelection).not.toHaveBeenCalled();
  });
  it("retires stale Nemotron preferences and defaults to Groq GPT-OSS", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
    const selection = await resolveAgentModelSelection({ session: { id: "step-12345678", auth: { initiator: { attributes: { modelId: "nvidia/nemotron-3.5-lightning:free", taskStepId: "step-12345678" } } } } });
    expect(mocks.createGroqAgentModelSelection).toHaveBeenCalledWith("openai/gpt-oss-120b", "step-12345678");
    expect(selection).toMatchObject({ modelContextWindowTokens: 6_000 });
  });
  it.each(["direct", "gateway"])("rejects %s routing while paid entitlement is unavailable", async (routingMode) => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", routingMode);
    await expect(resolveAgentModelSelection({ session: { id: "step-12345678", auth: { initiator: { attributes: { modelId: "openai/gpt-oss-120b", taskStepId: "step-12345678" } } } } }))
      .rejects.toThrow("Paid hosted models are unavailable until an active subscription is verified.");
    expect(mocks.createGroqAgentModelSelection).not.toHaveBeenCalled();
  });
  it("rejects the retired OpenRouter routing mode", () => {
    expect(() => resolveAgentModelRoutingMode("openrouter")).toThrow("Agent model routing is not configured.");
  });
});
