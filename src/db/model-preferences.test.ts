import { describe, expect, it, vi } from "vitest";
import { isFreeAgentModel } from "../ai/model-catalog.js";
import {
  getUserModelPreference,
  setUserModelPreference,
} from "./model-preferences.js";
import type { DatabaseTransactionClient } from "./transaction.js";

function createClient(rows: unknown[] = []) {
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({
    rows,
    rowCount: rows.length,
  }));
  return { query, asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient };
}

describe("user model preferences", () => {
  it("returns no model when no preference exists", async () => {
    const client = createClient();
    await expect(getUserModelPreference(client.asClient, "user-123")).resolves.toBeNull();
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining("FROM app.user_preferences"), ["user-123"]);
  });

  it("returns a stored supported model", async () => {
    const client = createClient([{ modelId: "qwen/qwen3.8-27b" }]);
    await expect(getUserModelPreference(client.asClient, "user-123")).resolves.toBe("qwen/qwen3.8-27b");
  });

  it("ignores a stale or unsupported stored preference instead of substituting a default", async () => {
    const client = createClient([{ modelId: "provider/unreviewed-model" }]);
    await expect(getUserModelPreference(client.asClient, "user-123")).resolves.toBeNull();
  });

  it("upserts only allowlisted model IDs", async () => {
    const client = createClient();
    await expect(setUserModelPreference(client.asClient, {
      userSubject: "user-123",
      modelId: "qwen/qwen3.8-27b",
    })).resolves.toBe("qwen/qwen3.8-27b");
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("ON CONFLICT (user_subject)"),
      ["user-123", "qwen/qwen3.8-27b"],
    );
    expect(isFreeAgentModel("qwen/qwen3.8-27b")).toBe(true);
  });

  it("rejects an unsupported model before database access", async () => {
    const client = createClient();
    await expect(setUserModelPreference(client.asClient, {
      userSubject: "user-123",
      modelId: "openai/unapproved",
    })).rejects.toThrow("not supported");
    expect(client.query).not.toHaveBeenCalled();
  });
});
