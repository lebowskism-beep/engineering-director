import { describe, expect, it, vi } from "vitest";

vi.mock("node:crypto", () => ({ randomUUID: () => "81000000-0000-4000-8000-000000000001" }));
import {
  createExternalAgentGrant,
  hasActiveExternalAgentGrant,
  listExternalAgentGrants,
  revokeExternalAgentGrant,
} from "./external-agent-grants.js";
import type { DatabaseTransactionClient } from "./transaction.js";

function clientWith(results: Array<{ rows?: unknown[]; rowCount?: number | null }>) {
  const query = vi.fn(async (_queryText: string, _values?: unknown[]) => {
    const next = results.shift();
    if (!next) throw new Error("Unexpected database query.");
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? (next.rows?.length ?? 0) };
  });
  return { client: { query, release: vi.fn() } as unknown as DatabaseTransactionClient, query };
}

const identity = {
  tenantId: "11000000-0000-4000-8000-000000000001",
  workspaceId: "22000000-0000-4000-8000-000000000002",
  actorSubject: "verified-user",
  oauthClientId: "approved-oauth-client",
};

describe("external-agent grants", () => {
  it("creates a bounded capability grant and writes an audit event", async () => {
    const { client, query } = clientWith([
      { rows: [{ grantId: "81000000-0000-4000-8000-000000000001", expiresAt: "1800000000000" }], rowCount: 1 },
      { rowCount: 1 },
    ]);
    const grant = await createExternalAgentGrant(client, {
      ...identity, capabilities: ["project.read", "artifact.read", "nova.chat"], expiresInMs: 60_000,
    });
    expect(grant.capabilities).toEqual(["project.read", "artifact.read", "nova.chat"]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0]?.[1]?.[3]).toBe(identity.oauthClientId);
    expect(query.mock.calls[1]?.[0]).toContain("external_agent.grant_created");
  });

  it("rejects duplicate, unknown, and excessive capabilities before database access", async () => {
    const { client, query } = clientWith([]);
    await expect(createExternalAgentGrant(client, {
      ...identity, capabilities: ["project.read", "project.read"],
    })).rejects.toThrow(/capabilities/);
    await expect(createExternalAgentGrant(client, {
      ...identity, capabilities: ["admin"],
    })).rejects.toThrow(/capabilities/);
    await expect(createExternalAgentGrant(client, {
      ...identity, capabilities: ["project.read"], expiresInMs: 90 * 24 * 60 * 60 * 1000 + 1,
    })).rejects.toThrow(/expiry/);
    expect(query).not.toHaveBeenCalled();
  });

  it("checks exact user, tenant, workspace, client and capability", async () => {
    const { client, query } = clientWith([{ rows: [{}], rowCount: 1 }]);
    await expect(hasActiveExternalAgentGrant(client, {
      ...identity, capability: "nova.chat",
    })).resolves.toBe(true);
    expect(query.mock.calls[0]?.[1]).toEqual([
      identity.tenantId, identity.workspaceId, identity.actorSubject,
      identity.oauthClientId, "nova.chat",
    ]);
  });

  it("revokes only the actor's active grant and audits the revocation", async () => {
    const { client, query } = clientWith([
      { rows: [{ oauthClientId: identity.oauthClientId, capabilities: ["project.read"] }], rowCount: 1 },
      { rowCount: 1 },
    ]);
    await expect(revokeExternalAgentGrant(client, {
      tenantId: identity.tenantId, workspaceId: identity.workspaceId,
      actorSubject: identity.actorSubject, grantId: "81000000-0000-4000-8000-000000000001",
    })).resolves.toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]?.[0]).toContain("external_agent.grant_revoked");
  });

  it("returns only grants created by the current actor", async () => {
    const { client, query } = clientWith([{
      rows: [{
        grantId: "81000000-0000-4000-8000-000000000001",
        tenantId: identity.tenantId, workspaceId: identity.workspaceId,
        oauthClientId: identity.oauthClientId, capabilities: ["project.read"],
        grantedBySubject: identity.actorSubject, expiresAt: "1800000000000", revokedAt: null,
      }],
    }]);
    const grants = await listExternalAgentGrants(client, {
      tenantId: identity.tenantId, workspaceId: identity.workspaceId, actorSubject: identity.actorSubject,
    });
    expect(grants).toHaveLength(1);
    expect(grants[0]?.oauthClientId).toBe(identity.oauthClientId);
    expect(query.mock.calls[0]?.[1]).toEqual([
      identity.tenantId, identity.workspaceId, identity.actorSubject,
    ]);
  });
});
