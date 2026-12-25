import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reserveProviderQuota: vi.fn(),
  updateProviderQuotaReservation: vi.fn(),
}));
vi.mock("./provider-quota-ledger.js", () => mocks);
import { reserveGroqQuota, markGroqQuotaReservation } from "./groq-quota-budget.js";

describe("Groq quota policy adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reserveProviderQuota.mockResolvedValue({
      requestKey: "00000000-0000-4000-8000-000000000001",
      idempotencyKey: "a".repeat(64),
      estimatedTokens: 1_500,
      estimatedNeurons: 0,
    });
    mocks.updateProviderQuotaReservation.mockResolvedValue(undefined);
  });

  it("uses the published Groq free-plan limits independently for the selected model", async () => {
    const idempotencyKey = "b".repeat(64);
    const result = await reserveGroqQuota({ modelId: "openai/gpt-oss-120b", estimatedTokens: 1_500, idempotencyKey });
    expect(result.requestKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(mocks.reserveProviderQuota).toHaveBeenCalledWith({
      policy: {
        providerId: "groq",
        modelId: "openai/gpt-oss-120b",
        quotaScope: "model",
        requestsPerMinute: 10,
        requestsPerDay: 100,
        tokensPerMinute: 8_000,
        tokensPerDay: 200_000,
        dailyWindow: "provider-header",
      },
      idempotencyKey,
      estimatedTokens: 1_500,
    });
  });

  it("preserves per-model quota isolation for GPT-OSS 120B and Qwen", async () => {
    for (const modelId of ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"] as const) {
      await reserveGroqQuota({ modelId, estimatedTokens: 500, idempotencyKey: "c".repeat(64) });
      expect(mocks.reserveProviderQuota.mock.calls.at(-1)?.[0].policy.modelId).toBe(modelId);
    }
  });

  it("records submit, response, and ambiguous states through the generic ledger", async () => {
    await markGroqQuotaReservation("00000000-0000-4000-8000-000000000001", "submitted");
    await markGroqQuotaReservation("00000000-0000-4000-8000-000000000001", "response_received", { providerRequestId: "provider-123", requestsResetAt: "2026-12-25T12:00:00.000Z", remainingRequests: 97, remainingTokens: 7800 });
    await markGroqQuotaReservation("00000000-0000-4000-8000-000000000001", "ambiguous");
    expect(mocks.updateProviderQuotaReservation).toHaveBeenNthCalledWith(1, "00000000-0000-4000-8000-000000000001", "submitted", undefined);
    expect(mocks.updateProviderQuotaReservation).toHaveBeenNthCalledWith(2, "00000000-0000-4000-8000-000000000001", "response_received", { providerRequestId: "provider-123", requestsResetAt: "2026-12-25T12:00:00.000Z", remainingRequests: 97, remainingTokens: 7800 });
    expect(mocks.updateProviderQuotaReservation).toHaveBeenNthCalledWith(3, "00000000-0000-4000-8000-000000000001", "ambiguous", undefined);
  });
});
