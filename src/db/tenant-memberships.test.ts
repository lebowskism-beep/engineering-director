import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "./transaction.js";
import { findActiveTenantMembership, listActiveTenantMemberships } from "./tenant-memberships.js";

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


describe("listActiveTenantMemberships", () => {
  it("returns all active memberships in deterministic order", async () => {
    const secondTenant = "20000000-0000-4000-8000-000000000002";
    const client = createClient([
      { tenantId, userSubject, role: "owner" },
      { tenantId: secondTenant, userSubject, role: "member" },
    ]);

    await expect(listActiveTenantMemberships(client, userSubject)).resolves.toEqual([
      { tenantId, userSubject, role: "owner" },
      { tenantId: secondTenant, userSubject, role: "member" },
    ]);
    const [query, values] = client.query.mock.calls[0] as [string, string[]];
    expect(query).toContain("ORDER BY membership.created_at ASC, membership.tenant_id ASC");
    expect(query).toContain("FOR SHARE OF membership, tenant");
    expect(values).toEqual([userSubject]);
  });

  it("returns an empty list for a new user", async () => {
    const client = createClient([]);
    await expect(listActiveTenantMemberships(client, userSubject)).resolves.toEqual([]);
  });

  it("rejects invalid subjects and malformed membership rows", async () => {
    const invalidSubjectClient = createClient([]);
    await expect(listActiveTenantMemberships(invalidSubjectClient, "bad\nsubject")).rejects.toThrow(
      "valid user subject",
    );
    expect(invalidSubjectClient.query).not.toHaveBeenCalled();

    const malformed = createClient([{ tenantId: "not-a-uuid", userSubject, role: "owner" }]);
    await expect(listActiveTenantMemberships(malformed, userSubject)).rejects.toThrow(
      "invalid record",
    );
  });
});
