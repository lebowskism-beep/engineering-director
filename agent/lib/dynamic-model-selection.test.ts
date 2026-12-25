import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAgentModelRoutingMode } from "./direct-models.js";
const mocks = vi.hoisted(() => ({
  createGroqAgentModelSelection: vi.fn((modelId: string, taskId: string) => ({ model: { modelId, taskId } as never, modelContextWindowTokens: 6_000 })),
  createProviderPoolModelSelection: vi.fn((request: Record<string, unknown>) => ({
    provider: "groq",
    modelId: "openai/gpt-oss-120b",
    model: { request } as never,
    modelContextWindowTokens: 6_000,
    disclosure: "Groq free plan",
    fallbackIndex: 0,
  })),
}));
vi.mock("../../src/ai/groq-model-provider.js", () => ({ createGroqAgentModelSelection: mocks.createGroqAgentModelSelection }));
vi.mock("../../src/ai/provider-pool-runtime.js", () => ({ createProviderPoolModelSelection: mocks.createProviderPoolModelSelection }));
vi.mock("./mock-model.js", () => ({ MOCK_MODELS: false, SCRIPTED_MODEL: {} }));
import { resolveAgentModelSelection } from "./dynamic-model-selection.js";

describe("hosted and paid model routing", () => {
  afterEach(() => { vi.unstubAllEnvs(); mocks.createGroqAgentModelSelection.mockClear(); mocks.createProviderPoolModelSelection.mockClear(); });
  it.each(["qwen/qwen3.8-27b"])(
    "routes %s to the direct Groq provider", async (modelId) => {
      vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
      vi.stubEnv("ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT", "true");
      vi.stubEnv("ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID", "owner-123");
      const selection = await resolveAgentModelSelection({
        session: { auth: { initiator: { attributes: { modelId } }, current: { principalType: "user", principalId: "owner-123" } } },
        turn: { id: "turn-12345678" },
      });
      expect(mocks.createGroqAgentModelSelection).toHaveBeenCalledWith(modelId, "turn-12345678");
      expect(selection).toMatchObject({ modelContextWindowTokens: 6_000 });
    },
  );
  it("fails closed when the durable task-step ID is missing", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
    await expect(resolveAgentModelSelection({ session: { auth: { initiator: { attributes: { modelId: "openai/gpt-oss-120b" } } } } }))
      .rejects.toThrow("durable Eve turn ID");
    expect(mocks.createGroqAgentModelSelection).not.toHaveBeenCalled();
  });
  it("retires stale Nemotron preferences and defaults to Groq Qwen 3.8", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "groq");
    vi.stubEnv("ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT", "true");
    vi.stubEnv("ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID", "owner-123");
    const selection = await resolveAgentModelSelection({
      session: { auth: { initiator: { attributes: { modelId: "nvidia/nemotron-3.5-lightning:free" } }, current: { principalType: "user", principalId: "owner-123" } } },
      turn: { id: "turn-12345678" },
    });
    expect(mocks.createGroqAgentModelSelection).toHaveBeenCalledWith("qwen/qwen3.8-27b", "turn-12345678");
    expect(selection).toMatchObject({ modelContextWindowTokens: 6_000 });
  });
  it("selects the provider pool by task tier and authenticated internal-owner context", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "pool");
    vi.stubEnv("ENGINEERING_PROVIDER_DATA_CLASSIFICATION", "public-synthetic");
    vi.stubEnv("ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT", "true");
    vi.stubEnv("ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID", "owner-123");
    const result = await resolveAgentModelSelection({
      session: {
        auth: {
          initiator: { attributes: { modelId: "qwen/qwen3.8-27b" } },
          current: { principalType: "user", principalId: "owner-123" },
        },
      },
      turn: { id: "turn-12345678", input: "Design the architecture and analyze trade-offs." },
    });
    expect(mocks.createProviderPoolModelSelection).toHaveBeenCalledWith(expect.objectContaining({
      taskStepId: "turn-12345678",
      taskStep: expect.objectContaining({
        taskType: "plan-architect",
        dataClass: "public-synthetic",
        checkpointId: "turn-12345678",
        idempotencyKey: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      tier: "reasoning",
      dataClassification: "non-sensitive",
      isAuthorizedInternalOwner: true,
      singleOwnerInternalDeployment: true,
      requiresToolCalling: true,
      preferredGroqModelId: "qwen/qwen3.8-27b",
    }));
    expect(result).toMatchObject({ modelContextWindowTokens: 6_000 });
  });

  it("routes specialist model preferences to the reasoning tier", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "pool");
    vi.stubEnv("ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT", "true");
    vi.stubEnv("ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID", "owner-123");
    await resolveAgentModelSelection({
      session: { auth: { current: { principalType: "user", principalId: "owner-123" } } },
      turn: { id: "turn-12345678", input: "Review the implementation." },
    }, "nvidia/nemotron-3-ultra-550b-a55b");
    expect(mocks.createProviderPoolModelSelection).toHaveBeenCalledWith(expect.objectContaining({
      tier: "reasoning",
      preferredNvidiaModelId: "nvidia/nemotron-3-ultra-550b-a55b",
    }));
  });

  it("defaults provider-pool data classification to sensitive for the authenticated owner", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "pool");
    vi.stubEnv("ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID", "owner-123");
    vi.stubEnv("ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT", "true");
    const result = await resolveAgentModelSelection({
      session: { auth: { current: { principalType: "user", principalId: "owner-123" } } },
      turn: { id: "turn-12345678", input: "Implement a small fix." },
    });
    expect(mocks.createProviderPoolModelSelection).toHaveBeenCalledWith(expect.objectContaining({
      tier: "workhorse",
      dataClassification: "sensitive",
      isAuthorizedInternalOwner: true,
      singleOwnerInternalDeployment: true,
    }));
    expect(result).toMatchObject({ modelContextWindowTokens: 6_000 });
  });

  it("blocks provider-pool access for a different authenticated user", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "pool");
    vi.stubEnv("ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID", "owner-123");
    vi.stubEnv("ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT", "true");
    await expect(resolveAgentModelSelection({
      session: { auth: { current: { principalType: "user", principalId: "someone-else" } } },
      turn: { id: "turn-12345678", input: "Implement a small fix." },
    })).rejects.toThrow("authenticated single-owner internal Preview deployment");
    expect(mocks.createProviderPoolModelSelection).not.toHaveBeenCalled();
  });

  it("blocks provider-pool routing in Production even for the authenticated owner", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "pool");
    vi.stubEnv("ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT", "true");
    vi.stubEnv("ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID", "owner-123");
    vi.stubEnv("VERCEL_ENV", "production");
    await expect(resolveAgentModelSelection({
      session: { auth: { current: { principalType: "user", principalId: "owner-123" } } },
      turn: { id: "turn-12345678", input: "Implement a small fix." },
    })).rejects.toThrow("public multi-user and Production use are blocked");
    expect(mocks.createProviderPoolModelSelection).not.toHaveBeenCalled();
  });

  it("requires a durable Eve turn ID before provider-pool routing", async () => {
    vi.stubEnv("ENGINEERING_DIRECT_MODEL_ROUTING", "pool");
    await expect(resolveAgentModelSelection({ session: { auth: {} }, turn: null }))
      .rejects.toThrow("durable Eve turn ID");
    expect(mocks.createProviderPoolModelSelection).not.toHaveBeenCalled();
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
