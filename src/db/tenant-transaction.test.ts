import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "./transaction.js";
import type { DatabaseIdentityContext } from "./signed-context.js";
import {
  createDatabaseTenantTransactionRunner,
  type DatabaseContextTransactionRunner,
} from "./tenant-transaction.js";

const scope = {
  userSubject: "verified-subject-1",
  tenantId: "10000000-0000-4000-8000-000000000001",
};

function harness(membership: { tenantId?: string; userSubject?: string; role?: string } | null) {
  const client = {
    query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    release: vi.fn(),
  } as unknown as DatabaseTransactionClient;
  const events: string[] = [];
  const runner: DatabaseContextTransactionRunner = async (context, work) => {
    events.push(`context:${context.kind}`);
    return work(client);
  };
  const resolveTenant = vi.fn(async () => {
    events.push("membership-lookup");
    if (!membership) throw new Error("No active tenant membership.");
    return {
      tenantId: membership.tenantId ?? scope.tenantId,
      userSubject: membership.userSubject ?? scope.userSubject,
      role: (membership.role ?? "member") as "owner" | "admin" | "member" | "viewer",
    };
  });
  const install = vi.fn(async (_client: DatabaseTransactionClient, context: DatabaseIdentityContext) => {
    events.push(`context:${context.kind}`);
  });
  const work = vi.fn(async () => "protected-result");
  const withTenant = createDatabaseTenantTransactionRunner(
    runner,
    install as never,
    resolveTenant as never,
  );
  return { client, events, resolveTenant, install, work, withTenant };
}

describe("authenticated tenant transaction", () => {
  it("starts subject-scoped, resolves live membership, then promotes the same transaction", async () => {
    const h = harness({ role: "member" });
    await expect(h.withTenant(scope, h.work)).resolves.toBe("protected-result");

    expect(h.events).toEqual(["context:subject", "membership-lookup", "context:tenant"]);
    expect(h.resolveTenant).toHaveBeenCalledWith(h.client, scope.userSubject, scope.tenantId);
    expect(h.install).toHaveBeenCalledWith(h.client, {
      kind: "tenant",
      userSubject: scope.userSubject,
      tenantId: scope.tenantId,
    });
    expect(h.work).toHaveBeenCalledWith(h.client, expect.objectContaining({
      tenantId: scope.tenantId,
      userSubject: scope.userSubject,
      role: "member",
    }));
  });

  it("resolves an omitted selection from the caller's active memberships", async () => {
    const h = harness({ role: "owner" });
    const { tenantId: _tenantId, ...scopeWithoutTenant } = scope;
    await expect(h.withTenant(scopeWithoutTenant, h.work)).resolves.toBe("protected-result");
    expect(h.resolveTenant).toHaveBeenCalledWith(h.client, scope.userSubject, undefined);
  });

  it("does not promote or execute protected work when membership resolution fails", async () => {
    const h = harness(null);
    await expect(h.withTenant(scope, h.work)).rejects.toThrow("No active tenant membership");
    expect(h.install).not.toHaveBeenCalled();
    expect(h.work).not.toHaveBeenCalled();
    expect(h.events).toEqual(["context:subject", "membership-lookup"]);
  });

  it("passes membership role to the caller without making role decisions", async () => {
    const h = harness({ role: "viewer" });
    await expect(h.withTenant(scope, h.work)).resolves.toBe("protected-result");
    expect(h.work).toHaveBeenCalledWith(h.client, expect.objectContaining({ role: "viewer" }));
  });
});
