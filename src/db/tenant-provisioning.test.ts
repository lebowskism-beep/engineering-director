import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createTenantForUser,
  TenantProvisioningError,
} from "./tenant-provisioning.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const input = {
  userSubject: "neon-user-subject-123",
  requestKey: "tenant-create-request-1",
  name: "  Engineering Team  ",
};
const normalizedName = "Engineering Team";
const payloadHash = createHash("sha256")
  .update(JSON.stringify({ name: normalizedName }), "utf8")
  .digest("hex");
const tenantId = "10000000-0000-4000-8000-000000000001";

function createClient(
  responses: Array<{ rows?: unknown[]; rowCount?: number | null }>,
) {
  const queue = [...responses];
  const query = vi.fn(async (queryText: string, _values?: unknown[]) => {
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected query: ${queryText}`);
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? 0 };
  });
  return { query, asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient };
}

describe("first-tenant provisioning", () => {
  it("creates a tenant, owner membership, idempotency record, and audit event atomically", async () => {
    const { query, asClient } = createClient([
      { rows: [{ request_key: input.requestKey }], rowCount: 1 },
      {
        rows: [{
          payloadHash,
          status: "pending",
          tenantId: null,
          tenantName: null,
          tenantStatus: null,
          membershipStatus: null,
        }],
        rowCount: 1,
      },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [{ tenant_id: tenantId }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);

    const result = await createTenantForUser(asClient, input);

    expect(result).toEqual({
      tenantId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: normalizedName,
      role: "owner",
      created: true,
    });
    expect(query).toHaveBeenCalledTimes(6);
    expect(query.mock.calls[0]?.[0]).toContain("ON CONFLICT (user_subject, request_key) DO NOTHING");
    expect(query.mock.calls[0]?.[1]).toEqual([input.userSubject, input.requestKey, payloadHash]);
    expect(query.mock.calls[1]?.[0]).toContain("FOR UPDATE OF r");
    expect(query.mock.calls[2]?.[0]).toContain("INSERT INTO app.tenants");
    expect(query.mock.calls[2]?.[1]?.[1]).toBe(normalizedName);
    expect(query.mock.calls[3]?.[0]).toContain("'owner', 'active'");
    expect(query.mock.calls[4]?.[0]).toContain("status = 'completed'");
    expect(query.mock.calls[5]?.[0]).toContain("'tenant.created'");
  });

  it("returns the original tenant on an idempotent replay", async () => {
    const { query, asClient } = createClient([
      { rows: [], rowCount: 0 },
      {
        rows: [{
          payloadHash,
          status: "completed",
          tenantId,
          tenantName: "Engineering Team",
          tenantStatus: "active",
          membershipStatus: "active",
        }],
        rowCount: 1,
      },
    ]);

    await expect(createTenantForUser(asClient, input)).resolves.toEqual({
      tenantId,
      name: "Engineering Team",
      role: "owner",
      created: false,
    });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("rejects reuse of an idempotency key with a different tenant name", async () => {
    const { query, asClient } = createClient([
      { rows: [], rowCount: 0 },
      {
        rows: [{
          payloadHash: "f".repeat(64),
          status: "completed",
          tenantId,
          tenantName: "Different Team",
          tenantStatus: "active",
          membershipStatus: "active",
        }],
        rowCount: 1,
      },
    ]);

    await expect(createTenantForUser(asClient, input)).rejects.toMatchObject({
      code: "idempotency_conflict",
    });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("fails closed on a previously committed incomplete reservation", async () => {
    const { query, asClient } = createClient([
      { rows: [], rowCount: 0 },
      {
        rows: [{
          payloadHash,
          status: "pending",
          tenantId: null,
          tenantName: null,
          tenantStatus: null,
          membershipStatus: null,
        }],
        rowCount: 1,
      },
    ]);

    await expect(createTenantForUser(asClient, input)).rejects.toMatchObject({
      code: "tenant_creation_incomplete",
    });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("does not restore a revoked owner membership on replay", async () => {
    const { query, asClient } = createClient([
      { rows: [], rowCount: 0 },
      {
        rows: [{
          payloadHash,
          status: "completed",
          tenantId,
          tenantName: "Engineering Team",
          tenantStatus: "active",
          membershipStatus: "revoked",
        }],
        rowCount: 1,
      },
    ]);

    await expect(createTenantForUser(asClient, input)).rejects.toMatchObject({
      code: "not_authorized",
    });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid tenant names and idempotency keys before database access", async () => {
    const { query, asClient } = createClient([]);
    await expect(
      createTenantForUser(asClient, { ...input, name: "   " }),
    ).rejects.toBeInstanceOf(TenantProvisioningError);
    await expect(
      createTenantForUser(asClient, { ...input, requestKey: "bad\nkey" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(query).not.toHaveBeenCalled();
  });

  it("does not report success when the audit write fails", async () => {
    const { query, asClient } = createClient([
      { rows: [{ request_key: input.requestKey }], rowCount: 1 },
      {
        rows: [{
          payloadHash,
          status: "pending",
          tenantId: null,
          tenantName: null,
          tenantStatus: null,
          membershipStatus: null,
        }],
        rowCount: 1,
      },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [{ tenant_id: tenantId }], rowCount: 1 },
    ]);

    query.mockImplementation(async (queryText: string) => {
      if (queryText.includes("tenant.created")) throw new Error("audit write failed");
      const next = [
        { rows: [{ request_key: input.requestKey }], rowCount: 1 },
        {
          rows: [{
            payloadHash,
            status: "pending",
            tenantId: null,
            tenantName: null,
            tenantStatus: null,
            membershipStatus: null,
          }],
          rowCount: 1,
        },
        { rows: [], rowCount: 1 },
        { rows: [], rowCount: 1 },
        { rows: [{ tenant_id: tenantId }], rowCount: 1 },
      ].shift();
      return { rows: next?.rows ?? [], rowCount: next?.rowCount ?? 0 };
    });

    await expect(createTenantForUser(asClient, input)).rejects.toThrow("audit write failed");
  });
});
