import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  withDatabaseTransaction: vi.fn(),
  query: vi.fn(),
}));
vi.mock("../db/transaction.js", () => ({ withDatabaseTransaction: mocks.withDatabaseTransaction }));
import { reserveProviderQuota, updateProviderQuotaReservation } from "./provider-quota-ledger.js";

const policy = {
  providerId: "groq" as const,
  modelId: "openai/gpt-oss-120b",
  quotaScope: "model" as const,
  requestsPerMinute: 10,
  requestsPerDay: 100,
  tokensPerMinute: 8_000,
  tokensPerDay: 200_000,
  dailyWindow: "rolling-24h" as const,
};

describe("provider-neutral quota and request ledger", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT status")) return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT count(*)")) return { rows: [{ rpm: 0, rpd: 0, tpm: 0, tpd: 0, npd: 0 }], rowCount: 1 };
      if (sql.includes("UPDATE app.provider_quota_reservations")) return { rows: [{ id: "reservation" }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: { query: typeof mocks.query }) => Promise<unknown>) =>
      work({ query: mocks.query }),
    );
  });

  it("locks per provider/model, rejects duplicate task-step keys, and reserves before inference", async () => {
    const idempotencyKey = "a".repeat(64);
    const reservation = await reserveProviderQuota({
      policy,
      idempotencyKey,
      estimatedTokens: 1_500,
    });
    expect(reservation.requestKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(mocks.query.mock.calls.map((call: unknown[]) => String(call[0]))).toEqual(expect.arrayContaining([
      expect.stringContaining("pg_advisory_xact_lock"),
      expect.stringContaining("SELECT status"),
      expect.stringContaining("SELECT count(*)"),
      expect.stringContaining("INSERT INTO app.provider_quota_reservations"),
    ]));
    expect(mocks.query.mock.calls.find((call: unknown[]) => String(call[0]).includes("SELECT status"))?.[1])
      .toEqual(["groq", "openai/gpt-oss-120b", idempotencyKey]);
  });

  it("blocks a repeated task-step idempotency key before quota lookup or provider I/O", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT status")) return { rows: [{ status: "ambiguous" }], rowCount: 1 };
      if (sql.includes("SELECT count(*)")) return { rows: [{ rpm: 0, rpd: 0, tpm: 0, tpd: 0, npd: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });
    await expect(reserveProviderQuota({ policy, idempotencyKey: "a".repeat(64), estimatedTokens: 100 }))
      .rejects.toThrow("already reserved or attempted");
    expect(mocks.query).not.toHaveBeenCalledWith(expect.stringContaining("SELECT count(*)"), expect.anything());
    expect(mocks.query).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO app.provider_quota_reservations"), expect.anything());
  });

  it("uses a different independent ledger key for each model", async () => {
    await reserveProviderQuota({ policy, idempotencyKey: "b".repeat(64), estimatedTokens: 100 });
    await reserveProviderQuota({
      policy: { ...policy, modelId: "openai/gpt-oss-20b" },
      idempotencyKey: "c".repeat(64),
      estimatedTokens: 100,
    });
    const locks = mocks.query.mock.calls.filter((call: unknown[]) => String(call[0]).includes("pg_advisory_xact_lock"));
    expect(locks[0]?.[1]?.[0]).toContain("groq:openai/gpt-oss-120b");
    expect(locks[1]?.[1]?.[0]).toContain("groq:openai/gpt-oss-20b");
  });

  it("hard-stops before insert when any configured limit is exhausted", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT status")) return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT count(*)")) return { rows: [{ rpm: 10, rpd: 10, tpm: 7_900, tpd: 7_900, npd: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });
    await expect(reserveProviderQuota({ policy, idempotencyKey: "d".repeat(64), estimatedTokens: 200 }))
      .rejects.toThrow("free quota is exhausted");
    expect(mocks.query).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO app.provider_quota_reservations"), expect.anything());
  });

  it("applies the correct provider reset clock for Gemini and Cloudflare", async () => {
    await reserveProviderQuota({
      policy: { providerId: "gemini", modelId: "gemini-3.5-flash-lite", quotaScope: "model", requestsPerDay: 500, dailyWindow: "america-los-angeles" },
      idempotencyKey: "e".repeat(64),
      estimatedTokens: 100,
    });
    expect(mocks.query.mock.calls.find((call: unknown[]) => String(call[0]).includes("SELECT count(*)"))?.[0])
      .toContain("America/Los_Angeles");
    vi.clearAllMocks();
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT status")) return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT count(*)")) return { rows: [{ rpm: 0, rpd: 0, tpm: 0, tpd: 0, npd: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: { query: typeof mocks.query }) => Promise<unknown>) =>
      work({ query: mocks.query }),
    );
    await reserveProviderQuota({
      policy: { providerId: "cloudflare", modelId: "@cf/google/gemma-4-26b-a4b-it", quotaScope: "provider", neuronsPerDay: 10_000, dailyWindow: "utc-calendar-day" },
      idempotencyKey: "f".repeat(64),
      estimatedNeurons: 100,
    });
    const cloudflareUsageQuery = mocks.query.mock.calls.find((call: unknown[]) => String(call[0]).includes("SELECT count(*)"));
    expect(cloudflareUsageQuery?.[0]).toContain("UTC");
    expect(cloudflareUsageQuery?.[1]).toEqual(["cloudflare", null]);
    const cloudflareLock = mocks.query.mock.calls.find((call: unknown[]) => String(call[0]).includes("pg_advisory_xact_lock"));
    expect(cloudflareLock?.[1]?.[0]).toContain("cloudflare:provider-account");
  });

  it("fails closed when a provider policy has no explicit hard limit", async () => {
    await expect(reserveProviderQuota({
      policy: { providerId: "nvidia-nim", modelId: "nvidia/test", quotaScope: "model", dailyWindow: "rolling-24h" },
      idempotencyKey: "9".repeat(64),
      estimatedTokens: 10,
    })).rejects.toThrow("missing a valid hard limit");
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("fails closed when an idempotency key is missing or malformed", async () => {
    await expect(reserveProviderQuota({ policy, idempotencyKey: "not-a-key", estimatedTokens: 100 }))
      .rejects.toThrow("stable SHA-256 task-step idempotency key");
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("advances durable request status and refuses missing reservations", async () => {
    await updateProviderQuotaReservation("00000000-0000-4000-8000-000000000001", "submitted");
    expect(mocks.query.mock.calls.some((call: unknown[]) => String(call[0]).includes("SET status = $2"))).toBe(true);
    mocks.query.mockImplementation(async () => ({ rows: [], rowCount: 0 }));
    await expect(updateProviderQuotaReservation("00000000-0000-4000-8000-000000000002", "ambiguous"))
      .rejects.toThrow("do not retry");
  });
});
