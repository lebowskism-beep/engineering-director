import { describe, expect, it, vi } from "vitest";
import { findWorkspaceAccess } from "./workspaces.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const userSubject = "neon-user-subject-123";

function createClient(rows: unknown[]) {
  const query = vi.fn(async (_queryText: string, _values?: unknown[]) => ({ rows, rowCount: rows.length }));
  return { query, asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient };
}

describe("findWorkspaceAccess", () => {
  it("returns a workspace only through active tenant membership", async () => {
    const client = createClient([{ workspaceId, status: "active", role: "member" }]);
    await expect(
      findWorkspaceAccess(client.asClient, tenantId, workspaceId, userSubject),
    ).resolves.toEqual({
      tenantId,
      workspaceId,
      userSubject,
      role: "member",
      status: "active",
    });
    const [query, values] = client.query.mock.calls[0] as [string, unknown[]];
    expect(query).toContain("membership.status = 'active'");
    expect(query).toContain("tenant.status = 'active'");
    expect(query).toContain("FOR SHARE OF workspace, membership, tenant");
    expect(values).toEqual([tenantId, workspaceId, userSubject]);
  });

  it("returns null when the workspace or membership is unavailable", async () => {
    const client = createClient([]);
    await expect(
      findWorkspaceAccess(client.asClient, tenantId, workspaceId, userSubject),
    ).resolves.toBeNull();
  });

  it("returns quarantined and archived states without granting an active workspace", async () => {
    for (const status of ["quarantined", "archived"]) {
      const client = createClient([{ workspaceId, status, role: "owner" }]);
      await expect(
        findWorkspaceAccess(client.asClient, tenantId, workspaceId, userSubject),
      ).resolves.toMatchObject({ status });
    }
  });

  it("rejects malformed identifiers before database access", async () => {
    const client = createClient([]);
    await expect(
      findWorkspaceAccess(client.asClient, "not-a-uuid", workspaceId, userSubject),
    ).rejects.toThrow("valid tenant");
    expect(client.query).not.toHaveBeenCalled();
  });

  it("fails closed on malformed database rows", async () => {
    const client = createClient([{ workspaceId: "not-a-uuid", status: "active", role: "owner" }]);
    await expect(
      findWorkspaceAccess(client.asClient, tenantId, workspaceId, userSubject),
    ).rejects.toThrow("invalid record");
  });
});
