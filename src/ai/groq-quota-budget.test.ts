import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  withDatabaseTransaction: vi.fn(),
  query: vi.fn(),
}));

vi.mock("../db/transaction.js", () => ({
  withDatabaseTransaction: mocks.withDatabaseTransaction,
}));

import { reserveGroqQuota } from "./groq-quota-budget.js";

describe("durable Groq quota reservations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT count(*)")) {
        return { rows: [{ rpm: 0, rpd: 0, tpm: 0, tpd: 0 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: { query: typeof mocks.query }) => Promise<unknown>) =>
      work({ query: mocks.query }),
    );
  });

  it("serializes, checks rolling minute/day budgets, and persists before returning", async () => {
    const result = await reserveGroqQuota({ modelId: "openai/gpt-oss-120b", estimatedTokens: 1_500 });
    expect(result.requestKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(mocks.query.mock.calls.map((call: unknown[]) => String(call[0]))).toEqual(expect.arrayContaining([
      expect.stringContaining("pg_advisory_xact_lock"),
      expect.stringContaining("SELECT count(*)"),
      expect.stringContaining("INSERT INTO app.groq_quota_reservations"),
    ]));
    const insert = mocks.query.mock.calls.find((call: unknown[]) => String(call[0]).includes("INSERT INTO app.groq_quota_reservations"));
    expect(insert?.[1]).toEqual(expect.arrayContaining(["openai/gpt-oss-120b", 1_500]));
    const usageQuery = mocks.query.mock.calls.find((call: unknown[]) => String(call[0]).includes("SELECT count(*)"));
    expect(usageQuery?.[1]).toEqual(["openai/gpt-oss-120b"]);
  });

  it("keeps each Groq model's organization quota independent", async () => {
    await reserveGroqQuota({ modelId: "openai/gpt-oss-120b", estimatedTokens: 100 });
    const usageQuery = mocks.query.mock.calls.find((call: unknown[]) => String(call[0]).includes("SELECT count(*)"));
    expect(usageQuery?.[1]).toEqual(["openai/gpt-oss-120b"]);
    vi.clearAllMocks();
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT count(*)")) {
        return { rows: [{ rpm: 0, rpd: 0, tpm: 0, tpd: 0 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: { query: typeof mocks.query }) => Promise<unknown>) =>
      work({ query: mocks.query }),
    );
    await reserveGroqQuota({ modelId: "openai/gpt-oss-20b", estimatedTokens: 100 });
    const otherModelQuery = mocks.query.mock.calls.find((call: unknown[]) => String(call[0]).includes("SELECT count(*)"));
    expect(otherModelQuery?.[1]).toEqual(["openai/gpt-oss-20b"]);
  });

  it("hard-stops at the requests-per-minute limit before inserting", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT count(*)")) {
        return { rows: [{ rpm: 10, rpd: 10, tpm: 1_000, tpd: 1_000 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });
    await expect(reserveGroqQuota({ modelId: "openai/gpt-oss-20b", estimatedTokens: 100 }))
      .rejects.toThrow("quota budget is exhausted");
    expect(mocks.query).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO app.groq_quota_reservations"), expect.anything());
  });

  it("hard-stops when the request would exceed the token-per-minute limit", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT count(*)")) {
        return { rows: [{ rpm: 1, rpd: 1, tpm: 7_500, tpd: 7_500 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });
    await expect(reserveGroqQuota({ modelId: "qwen/qwen3.8-27b", estimatedTokens: 600 }))
      .rejects.toThrow("quota budget is exhausted");
  });

  it("rejects invalid or over-limit estimates without opening a transaction", async () => {
    await expect(reserveGroqQuota({ modelId: "openai/gpt-oss-120b", estimatedTokens: 8_001 }))
      .rejects.toThrow("safe per-minute token budget");
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });
});
