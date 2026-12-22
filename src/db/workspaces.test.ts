import { describe, expect, it, vi } from "vitest";
import {
  findWorkspaceAccess,
  getWorkspaceDatabaseRevision,
  getWorkspaceDatabaseRevisionState,
  listActiveWorkspaces,
} from "./workspaces.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const userSubject = "neon-user-subject-123";
const repositoryUrl = "https://github.com/owner/repo";
const secondRepositoryUrl = "https://github.com/owner/second-repo";

function createClient(rows: unknown[]) {
  const query = vi.fn(async (_queryText: string, _values?: unknown[]) => ({ rows, rowCount: rows.length }));
  return { query, asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient };
}

describe("findWorkspaceAccess", () => {
  it("returns a workspace only through active tenant membership", async () => {
    const client = createClient([{ workspaceId, repositoryUrl, status: "active", role: "member" }]);
    await expect(
      findWorkspaceAccess(client.asClient, tenantId, workspaceId, userSubject),
    ).resolves.toEqual({
      tenantId,
      workspaceId,
      repositoryUrl,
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
      const client = createClient([{ workspaceId, repositoryUrl, status, role: "owner" }]);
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
    const client = createClient([{ workspaceId: "not-a-uuid", repositoryUrl, status: "active", role: "owner" }]);
    await expect(
      findWorkspaceAccess(client.asClient, tenantId, workspaceId, userSubject),
    ).rejects.toThrow("invalid record");
  });
});


describe("listActiveWorkspaces", () => {
  it("returns only active workspaces in deterministic order", async () => {
    const secondWorkspaceId = "30000000-0000-4000-8000-000000000003";
    const client = createClient([
      { workspaceId, repositoryUrl, status: "active", role: "owner" },
      { workspaceId: secondWorkspaceId, repositoryUrl: secondRepositoryUrl, status: "active", role: "owner" },
    ]);
    await expect(
      listActiveWorkspaces(client.asClient, tenantId, userSubject),
    ).resolves.toEqual([
      { tenantId, workspaceId, repositoryUrl, userSubject, role: "owner", status: "active" },
      { tenantId, workspaceId: secondWorkspaceId, repositoryUrl: secondRepositoryUrl, userSubject, role: "owner", status: "active" },
    ]);
    const [query, values] = client.query.mock.calls[0] as [string, unknown[]];
    expect(query).toContain("workspace.status = 'active'");
    expect(query).toContain("ORDER BY workspace.created_at ASC, workspace.id ASC");
    expect(query).toContain("FOR SHARE OF workspace, membership, tenant");
    expect(values).toEqual([tenantId, userSubject]);
  });

  it("returns an empty list when no active workspace is available", async () => {
    const client = createClient([]);
    await expect(
      listActiveWorkspaces(client.asClient, tenantId, userSubject),
    ).resolves.toEqual([]);
  });

  it("rejects invalid identifiers and malformed database rows", async () => {
    const invalid = createClient([]);
    await expect(
      listActiveWorkspaces(invalid.asClient, "not-a-uuid", userSubject),
    ).rejects.toThrow("valid tenant");
    expect(invalid.query).not.toHaveBeenCalled();

    const malformed = createClient([{ workspaceId: "not-a-uuid", repositoryUrl, status: "active", role: "owner" }]);
    await expect(
      listActiveWorkspaces(malformed.asClient, tenantId, userSubject),
    ).rejects.toThrow("invalid record");
  });
});

describe("getWorkspaceDatabaseRevision", () => {
  it("reads the durable revision only after active membership is verified", async () => {
    const query = vi.fn(async (queryText: string) => ({
      rows: queryText.includes("revision::text")
        ? [{ revision: "12" }]
        : [{ workspaceId, repositoryUrl, status: "active", role: "owner" }],
      rowCount: 1,
    }));
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    await expect(
      getWorkspaceDatabaseRevision(client, tenantId, workspaceId, userSubject, repositoryUrl),
    ).resolves.toBe(12);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0]?.[0]).toContain("membership.status = 'active'");
    expect(query.mock.calls[1]?.[0]).toContain("FOR SHARE");
  });


  it("reports whether a durable workspace operation is active", async () => {
    const query = vi.fn(async (queryText: string) => ({
      rows: queryText.includes("revision::text")
        ? [{ revision: "13", activeOperationId: "70000000-0000-4000-8000-000000000007", leaseValid: true }]
        : [{ workspaceId, repositoryUrl, status: "active", role: "owner" }],
      rowCount: 1,
    }));
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    await expect(
      getWorkspaceDatabaseRevisionState(client, tenantId, workspaceId, userSubject, repositoryUrl),
    ).resolves.toEqual({ revision: 13, stable: false, leaseValid: true });
  });

  it("rejects inactive workspace access and malformed revision values", async () => {
    const denied = createClient([]);
    await expect(
      getWorkspaceDatabaseRevision(denied.asClient, tenantId, workspaceId, userSubject, repositoryUrl),
    ).rejects.toThrow("active workspace membership");
    expect(denied.query).toHaveBeenCalledOnce();

    const query = vi.fn(async (queryText: string) => ({
      rows: queryText.includes("SELECT revision")
        ? [{ revision: "not-a-number" }]
        : [{ workspaceId, repositoryUrl, status: "active", role: "owner" }],
      rowCount: 1,
    }));
    const malformed = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    await expect(
      getWorkspaceDatabaseRevision(malformed, tenantId, workspaceId, userSubject, repositoryUrl),
    ).rejects.toThrow("revision is invalid");
  });
});

