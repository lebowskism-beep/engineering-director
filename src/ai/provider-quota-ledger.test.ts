import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  withDatabaseTransaction: vi.fn(),
  query: vi.fn(),
}));
vi.mock("../db/transaction.js", () => ({ withDatabaseTransaction: mocks.withDatabaseTransaction }));
import { reserveProviderQuota, updateProviderQuotaReservation } from "./provider-quota-ledger.js";

const groqPolicy = {
  providerId: "groq" as const,
  modelId: "openai/gpt-oss-120b",
  quotaScope: "model" as const,
  requestsPerMinute: 10,
  requestsPerDay: 100,
  tokensPerMinute: 8_000,
  tokensPerDay: 200_000,
  dailyWindow: "provider-header" as const,
};

describe("provider-neutral quota ledger adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.query.mockResolvedValue({
      rows: [{
        request_key: "00000000-0000-4000-8000-000000000001",
        idempotency_key: "a".repeat(64),
        estimated_tokens: 1_500,
        estimated_neurons: 0,
      }],
      rowCount: 1,
    });
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: { query: typeof mocks.query }) => Promise<unknown>) =>
      work({ query: mocks.query }),
    );
  });

  it("uses the database reservation function and maps the durable checkpoint", async () => {
    const idempotencyKey = "b".repeat(64);
    const reservation = await reserveProviderQuota({
      policy: groqPolicy,
      idempotencyKey,
      estimatedTokens: 1_500,
    });
    expect(reservation).toEqual({
      requestKey: "00000000-0000-4000-8000-000000000001",
      idempotencyKey: "a".repeat(64),
      estimatedTokens: 1_500,
      estimatedNeurons: 0,
    });
    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining("app.reserve_provider_quota"),
      [
        "groq",
        "openai/gpt-oss-120b",
        "model",
        idempotencyKey,
        1_500,
        0,
        10,
        100,
        8_000,
        200_000,
        null,
        "provider-header",
      ],
    );
  });

  it("sends Cloudflare Neuron budgets with provider-account scope and UTC reset", async () => {
    await reserveProviderQuota({
      policy: {
        providerId: "cloudflare",
        modelId: "@cf/google/gemma-4-26b-a4b-it",
        quotaScope: "provider",
        neuronsPerDay: 10_000,
        dailyWindow: "utc-calendar-day",
      },
      idempotencyKey: "c".repeat(64),
      estimatedTokens: 600,
      estimatedNeurons: 45,
    });
    expect(mocks.query.mock.calls[0]?.[1]).toEqual([
      "cloudflare",
      "@cf/google/gemma-4-26b-a4b-it",
      "provider",
      "c".repeat(64),
      600,
      45,
      null,
      null,
      null,
      null,
      10_000,
      "utc-calendar-day",
    ]);
  });

  it("rejects missing hard limits and invalid estimates before opening a transaction", async () => {
    await expect(reserveProviderQuota({
      policy: { providerId: "nvidia-nim", modelId: "nvidia/test", quotaScope: "model", dailyWindow: "rolling-24h" },
      idempotencyKey: "d".repeat(64),
      estimatedTokens: 10,
    })).rejects.toThrow("missing a valid hard limit");
    await expect(reserveProviderQuota({
      policy: groqPolicy,
      idempotencyKey: "bad-key",
      estimatedTokens: 10,
    })).rejects.toThrow("stable SHA-256 task-step idempotency key");
    await expect(reserveProviderQuota({
      policy: groqPolicy,
      idempotencyKey: "e".repeat(64),
      estimatedTokens: -1,
    })).rejects.toThrow("Provider quota estimate is invalid");
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("fails closed if the database function does not return a durable reservation", async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
    await expect(reserveProviderQuota({
      policy: groqPolicy,
      idempotencyKey: "f".repeat(64),
      estimatedTokens: 100,
    })).rejects.toThrow("not durably recorded");
  });

  it("advances status through the database-owned checkpoint function", async () => {
    mocks.query.mockResolvedValue({ rows: [{ updated: true }], rowCount: 1 });
    await updateProviderQuotaReservation("00000000-0000-4000-8000-000000000001", "submitted");
    expect(mocks.query).toHaveBeenCalledWith(
      "SELECT app.update_provider_quota_reservation($1::uuid, $2, $3, $4::timestamptz, $5::timestamptz, $6::integer, $7::integer) AS updated",
      ["00000000-0000-4000-8000-000000000001", "submitted", null, null, null, null, null],
    );
    mocks.query.mockResolvedValue({ rows: [{ updated: false }], rowCount: 1 });
    await expect(updateProviderQuotaReservation("00000000-0000-4000-8000-000000000002", "ambiguous"))
      .rejects.toThrow("do not retry");
  });
});
