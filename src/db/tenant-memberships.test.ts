import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "./transaction.js";
import { findActiveTenantMembership } from "./tenant-memberships.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const userSubject = "managed-auth-subject-a";

function createClient(rows: unknown[] = []) {
  return {
    query: vi.fn(async () => ({ rows, rowCount: rows.length })),
    release: vi.fn(),
  } as unknown as DatabaseTransactionClient & {
    query: ReturnType<typeof vi.fn>;
  };
}

describe("findActiveTenantMembership", () => {
  it("returns only an active membership in an active tenant", async () => {
    const client = createClient([{ tenantId, userSubject, role: "owner" }]);

    await expect(findActiveTenantMembership(client, tenantId, userSubject)).resolves.toEqual({
      tenantId,
      userSubject,
      role: "owner",
    });

    expect(client.query).toHaveBeenCalledOnce();
    const [query, values] = client.query.mock.calls[0] as [string, string[]];
    expect(query).toContain("membership.status = 'active'");
    expect(query).toContain("tenant.status = 'active'");
    expect(query).toContain("membership.tenant_id = $1::uuid");
    expect(query).toContain("membership.user_subject = $2");
    expect(values).toEqual([tenantId, userSubject]);
  });

  it("returns null when the tenant membership is missing, suspended, or revoked", async () => {
    const client = createClient([]);
    await expect(findActiveTenantMembership(client, tenantId, userSubject)).resolves.toBeNull();
  });

  it("rejects malformed tenant and user identifiers before querying", async () => {
    const client = createClient([]);
    await expect(findActiveTenantMembership(client, "not-a-uuid", userSubject)).rejects.toThrow(
      "valid tenant ID",
    );
    await expect(findActiveTenantMembership(client, tenantId, "")).rejects.toThrow(
      "valid user subject",
    );
    expect(client.query).not.toHaveBeenCalled();
  });

  it("fails closed on an unexpected role or mismatched database row", async () => {
    const badRole = createClient([{ tenantId, userSubject, role: "superuser" }]);
    await expect(findActiveTenantMembership(badRole, tenantId, userSubject)).rejects.toThrow(
      "invalid record",
    );

    const mismatched = createClient([{ tenantId, userSubject: "other-user", role: "member" }]);
    await expect(findActiveTenantMembership(mismatched, tenantId, userSubject)).rejects.toThrow(
      "invalid record",
    );
  });
});
