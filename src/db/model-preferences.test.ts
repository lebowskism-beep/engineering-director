import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AGENT_MODEL,
  isSupportedAgentModel,
} from "../ai/model-catalog.js";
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
  it("returns the reviewed default when no preference exists", async () => {
    const client = createClient();
    await expect(getUserModelPreference(client.asClient, "user-123")).resolves.toBe(DEFAULT_AGENT_MODEL);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining("FROM app.user_preferences"), ["user-123"]);
  });

  it("returns a stored supported model", async () => {
    const client = createClient([{ modelId: "anthropic/claude-sonnet-5.5" }]);
    await expect(getUserModelPreference(client.asClient, "user-123")).resolves.toBe("anthropic/claude-sonnet-5.5");
  });

  it("fails closed when stored preference is not in the model allowlist", async () => {
    const client = createClient([{ modelId: "provider/unreviewed-model" }]);
    await expect(getUserModelPreference(client.asClient, "user-123")).rejects.toThrow("not supported");
  });

  it("upserts only allowlisted model IDs", async () => {
    const client = createClient();
    await expect(setUserModelPreference(client.asClient, {
      userSubject: "user-123",
      modelId: "anthropic/claude-sonnet-5.5",
    })).resolves.toBe("anthropic/claude-sonnet-5.5");
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("ON CONFLICT (user_subject)"),
      ["user-123", "anthropic/claude-sonnet-5.5"],
    );
    expect(isSupportedAgentModel("anthropic/claude-sonnet-5.5")).toBe(true);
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
