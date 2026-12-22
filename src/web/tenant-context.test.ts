import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import {
  resolveActiveTenantForUser,
  TenantSelectionError,
} from "./tenant-context.js";

const tenantA = "10000000-0000-4000-8000-000000000001";
const tenantB = "20000000-0000-4000-8000-000000000002";
const userSubject = "verified-user-subject";

function client(rows: unknown[]) {
  const query = vi.fn(async () => ({ rows, rowCount: rows.length }));
  return {
    query,
    asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient,
  };
}

describe("resolveActiveTenantForUser", () => {
  it("selects the only active membership without a client hint", async () => {
    const db = client([{ tenantId: tenantA, userSubject, role: "owner" }]);
    await expect(resolveActiveTenantForUser(db.asClient, userSubject)).resolves.toEqual({
      tenantId: tenantA,
      userSubject,
      role: "owner",
    });
    expect(db.query).toHaveBeenCalledOnce();
  });

  it("honors a selected tenant only when the verified user is a member", async () => {
    const db = client([
      { tenantId: tenantA, userSubject, role: "owner" },
      { tenantId: tenantB, userSubject, role: "member" },
    ]);
    await expect(resolveActiveTenantForUser(db.asClient, userSubject, tenantB)).resolves.toMatchObject({
      tenantId: tenantB,
      role: "member",
    });
  });

  it("requires explicit selection when several memberships exist", async () => {
    const db = client([
      { tenantId: tenantA, userSubject, role: "owner" },
      { tenantId: tenantB, userSubject, role: "member" },
    ]);
    await expect(resolveActiveTenantForUser(db.asClient, userSubject)).rejects.toMatchObject({
      code: "tenant_selection_required",
    });
  });

  it("rejects a tenant hint outside the verified user's memberships", async () => {
    const db = client([{ tenantId: tenantA, userSubject, role: "owner" }]);
    await expect(resolveActiveTenantForUser(db.asClient, userSubject, tenantB)).rejects.toMatchObject({
      code: "tenant_not_found",
    });
  });

  it("rejects malformed tenant hints before querying storage", async () => {
    const db = client([]);
    await expect(resolveActiveTenantForUser(db.asClient, userSubject, "not-a-uuid")).rejects.toBeInstanceOf(
      TenantSelectionError,
    );
    expect(db.query).not.toHaveBeenCalled();
  });

  it("does not invent an organization when the user has no active membership", async () => {
    const db = client([]);
    await expect(resolveActiveTenantForUser(db.asClient, userSubject)).rejects.toMatchObject({
      code: "tenant_not_found",
    });
  });
});
