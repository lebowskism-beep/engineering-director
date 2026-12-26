import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "./transaction.js";
import type { DatabaseIdentityContext } from "./signed-context.js";
import {
  createDatabaseWorkspaceTransactionRunner,
  type DatabaseContextTransactionRunner,
} from "./workspace-transaction.js";

const scope = {
  userSubject: "verified-subject-1",
  tenantId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000002",
};

function harness(
  access: { tenantId?: string; workspaceId?: string; userSubject?: string; role?: string; status?: string } | null,
  membershipAvailable = true,
) {
  const client = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })), release: vi.fn() } as unknown as DatabaseTransactionClient;
  const events: string[] = [];
  const runner: DatabaseContextTransactionRunner = async (context, work) => {
    events.push(`context:${context.kind}`);
    return work(client);
  };
  const lookup = vi.fn(async () => {
    events.push("workspace-access-lookup");
    return access ? {
      tenantId: access.tenantId ?? scope.tenantId,
      workspaceId: access.workspaceId ?? scope.workspaceId,
      userSubject: access.userSubject ?? scope.userSubject,
      role: (access.role ?? "member") as "owner" | "admin" | "member" | "viewer",
      status: (access.status ?? "active") as "active" | "quarantined" | "archived",
    } : null;
  });
  const install = vi.fn(async (_client: DatabaseTransactionClient, context: DatabaseIdentityContext) => {
    events.push(`context:${context.kind}`);
  });
  const work = vi.fn(async () => "protected-result");
  const resolveTenant = vi.fn(async (_client: DatabaseTransactionClient, _subject: string, _selectedTenantId?: string | null) => {
    events.push("tenant-membership-lookup");
    if (!membershipAvailable) throw new Error("No active tenant membership.");
    return { tenantId: scope.tenantId, userSubject: scope.userSubject, role: "member" as const };
  });
  const withWorkspace = createDatabaseWorkspaceTransactionRunner(
    runner,
    lookup as never,
    install as never,
    resolveTenant as never,
  );
  return { client, events, lookup, install, resolveTenant, work, withWorkspace };
}

describe("authenticated workspace transaction", () => {
  it("starts subject-scoped, checks live membership, then promotes in the same transaction", async () => {
    const h = harness({ role: "member", status: "active" });
    await expect(h.withWorkspace(scope, h.work)).resolves.toBe("protected-result");
    expect(h.events).toEqual(["context:subject", "tenant-membership-lookup", "context:tenant", "workspace-access-lookup"]);
    expect(h.resolveTenant).toHaveBeenCalledWith(h.client, scope.userSubject, scope.tenantId);
    expect(h.lookup).toHaveBeenCalledWith(h.client, scope.tenantId, scope.workspaceId, scope.userSubject);
    expect(h.install).toHaveBeenCalledWith(h.client, {
      kind: "tenant",
      userSubject: scope.userSubject,
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
    });
    expect(h.work).toHaveBeenCalledWith(h.client, expect.objectContaining({ role: "member", status: "active" }));
  });

  it("resolves an omitted tenant selection from live memberships before workspace lookup", async () => {
    const h = harness({ role: "member", status: "active" });
    const { tenantId: _tenantId, ...scopeWithoutTenant } = scope;
    await expect(h.withWorkspace(scopeWithoutTenant, h.work)).resolves.toBe("protected-result");
    expect(h.resolveTenant).toHaveBeenCalledWith(h.client, scope.userSubject, undefined);
    expect(h.lookup).toHaveBeenCalledWith(h.client, scope.tenantId, scope.workspaceId, scope.userSubject);
    expect(h.events).toEqual(["context:subject", "tenant-membership-lookup", "context:tenant", "workspace-access-lookup"]);
  });

  it("does not promote or execute protected work when tenant membership is missing", async () => {
    const h = harness(null, false);
    await expect(h.withWorkspace(scope, h.work)).rejects.toThrow("No active tenant membership");
    expect(h.install).not.toHaveBeenCalled();
    expect(h.work).not.toHaveBeenCalled();
    expect(h.events).toEqual(["context:subject", "tenant-membership-lookup"]);
  });

  it("does not execute protected work when workspace access is missing after promotion", async () => {
    const h = harness(null);
    await expect(h.withWorkspace(scope, h.work)).rejects.toThrow("active workspace membership");
    expect(h.install).toHaveBeenCalledOnce();
    expect(h.work).not.toHaveBeenCalled();
    expect(h.events).toEqual(["context:subject", "tenant-membership-lookup", "context:tenant", "workspace-access-lookup"]);
  });

  it.each(["quarantined", "archived"])("rejects a %s workspace after database scope promotion", async (status) => {
    const h = harness({ status });
    await expect(h.withWorkspace(scope, h.work)).rejects.toThrow("active workspace membership");
    expect(h.install).toHaveBeenCalledOnce();
    expect(h.work).not.toHaveBeenCalled();
  });

  it("does not confuse membership validation with role authorization", async () => {
    const h = harness({ role: "viewer", status: "active" });
    await expect(h.withWorkspace(scope, h.work)).resolves.toBe("protected-result");
    expect(h.work).toHaveBeenCalledWith(h.client, expect.objectContaining({ role: "viewer" }));
  });
});
