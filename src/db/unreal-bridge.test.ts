import { describe, expect, it, vi } from "vitest";
import {
  consumeUnrealBridgeNonce,
  findActiveUnrealBridgeDeviceIdentity,
  findActiveUnrealBridgeDevicePublicKey,
  findActiveUnrealBridgeProjectForDevice,
  grantUnrealBridgeProjectDiscovery,
  hasActiveUnrealBridgeProjectDiscoveryGrant,
  listActiveUnrealBridgeDevices,
  listActiveUnrealBridgeProjects,
  pruneExpiredUnrealBridgeNonces,
  registerUnrealBridgeProject,
  recordUnrealBridgeDeviceSeen,
  revokeUnrealBridgeProjectDiscovery,
  revokeUnrealBridgeDevice,
} from "./unreal-bridge.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const deviceId = "20000000-0000-4000-8000-000000000002";
const projectId = "30000000-0000-4000-8000-000000000003";
const grantId = "40000000-0000-4000-8000-000000000004";
const nonce = "abcdefghijklmnopqrstuvwxyz0123456789_-";
const publicKeyPem = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA\n-----END PUBLIC KEY-----";

function createClient(rows: unknown[] = [], rowCount = rows.length) {
  const query = vi.fn(async () => ({ rows, rowCount }));
  return {
    query,
    asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient,
  };
}

describe("Unreal bridge database authorization", () => {
  it("loads only an active device public key under active tenant membership", async () => {
    const client = createClient([{ publicKeyPem }]);
    await expect(findActiveUnrealBridgeDevicePublicKey(client.asClient, tenantId, deviceId, "bridge-owner"))
      .resolves.toBe(publicKeyPem);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, string[]];
    expect(sql).toContain("device.status = 'active'");
    expect(sql).toContain("tenant.status = 'active'");
    expect(sql).toContain("membership.status = 'active'");
    expect(sql).toContain("FOR SHARE OF device, tenant, membership");
    expect(values).toEqual([tenantId, deviceId, "bridge-owner"]);
  });

  it("resolves a device identity from its active tenant membership without a browser subject", async () => {
    const client = createClient([{ publicKeyPem, userSubject: "bridge-owner" }]);
    await expect(findActiveUnrealBridgeDeviceIdentity(client.asClient, tenantId, deviceId))
      .resolves.toEqual({ publicKeyPem, userSubject: "bridge-owner" });
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, string[]];
    expect(sql).toContain("membership.status = 'active'");
    expect(sql).toContain("device.status = 'active'");
    expect(sql).not.toContain("FOR SHARE");
    expect(values).toEqual([tenantId, deviceId]);
  });

  it("updates last-seen only through an explicit authenticated-device heartbeat", async () => {
    const client = createClient([], 1);
    await expect(recordUnrealBridgeDeviceSeen(client.asClient, tenantId, deviceId)).resolves.toBeUndefined();
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, string[]];
    expect(sql).toContain("SET last_seen_at = now()");
    expect(sql).toContain("device.status = 'active'");
    expect(sql).toContain("tenant.status = 'active'");
    expect(sql).toContain("membership.status = 'active'");
    expect(values).toEqual([tenantId, deviceId]);
  });

  it("fails closed when an authenticated device is no longer active", async () => {
    const client = createClient([], 0);
    await expect(recordUnrealBridgeDeviceSeen(client.asClient, tenantId, deviceId))
      .rejects.toThrow("no longer active");
  });

  it("rejects missing or malformed device-only identity rows", async () => {
    const missing = createClient([]);
    await expect(findActiveUnrealBridgeDeviceIdentity(missing.asClient, tenantId, deviceId)).resolves.toBeNull();
    const malformed = createClient([{ publicKeyPem, userSubject: "bad\nsubject" }]);
    await expect(findActiveUnrealBridgeDeviceIdentity(malformed.asClient, tenantId, deviceId)).rejects.toThrow("identity is malformed");
  });

  it("returns null for a revoked or missing device and rejects malformed stored keys", async () => {
    const missing = createClient([]);
    await expect(findActiveUnrealBridgeDevicePublicKey(missing.asClient, tenantId, deviceId, "bridge-owner")).resolves.toBeNull();
    const malformed = createClient([{ publicKeyPem: "not a public key" }]);
    await expect(findActiveUnrealBridgeDevicePublicKey(malformed.asClient, tenantId, deviceId, "bridge-owner")).rejects.toThrow("malformed");
  });

  it("rejects invalid device scope before querying", async () => {
    const client = createClient([]);
    await expect(findActiveUnrealBridgeDevicePublicKey(client.asClient, "bad", deviceId, "bridge-owner")).rejects.toThrow("valid tenant");
    expect(client.query).not.toHaveBeenCalled();
  });

  it("atomically claims a nonce using the device/nonce unique key", async () => {
    const client = createClient([{ device_id: deviceId }], 1);
    await expect(consumeUnrealBridgeNonce(client.asClient, {
      deviceId, nonce, expiresAt: Date.now() + 60_000,
    })).resolves.toBe(true);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("ON CONFLICT (device_id, nonce) DO NOTHING");
    expect(sql).toContain("RETURNING device_id");
    expect(values).toEqual([deviceId, nonce, expect.any(Number)]);
  });

  it("reports a duplicate nonce as replay", async () => {
    const client = createClient([], 0);
    await expect(consumeUnrealBridgeNonce(client.asClient, {
      deviceId, nonce, expiresAt: Date.now() + 60_000,
    })).resolves.toBe(false);
  });

  it("rejects malformed or expired nonce claims before querying", async () => {
    const client = createClient([]);
    await expect(consumeUnrealBridgeNonce(client.asClient, {
      deviceId: "bad", nonce, expiresAt: Date.now() + 60_000,
    })).rejects.toThrow("invalid or expired");
    await expect(consumeUnrealBridgeNonce(client.asClient, {
      deviceId, nonce: "short", expiresAt: Date.now() + 60_000,
    })).rejects.toThrow("invalid or expired");
    await expect(consumeUnrealBridgeNonce(client.asClient, {
      deviceId, nonce, expiresAt: Date.now() - 1,
    })).rejects.toThrow("invalid or expired");
    expect(client.query).not.toHaveBeenCalled();
  });

  it("authorizes only the exact active project grant and tenant/device tuple", async () => {
    const client = createClient([{ id: grantId }], 1);
    await expect(hasActiveUnrealBridgeProjectDiscoveryGrant(client.asClient, {
      tenantId, deviceId, projectId, grantId,
    })).resolves.toBe(true);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, string[]];
    expect(sql).toContain("grant_record.capability = 'project:discover'");
    expect(sql).toContain("grant_record.status = 'active'");
    expect(sql).toContain("project.status = 'active'");
    expect(sql).toContain("device.status = 'active'");
    expect(sql).toContain("membership.status = 'active'");
    expect(values).toEqual([tenantId, deviceId, projectId, grantId]);
  });

  it("denies missing or revoked grants", async () => {
    const client = createClient([], 0);
    await expect(hasActiveUnrealBridgeProjectDiscoveryGrant(client.asClient, {
      tenantId, deviceId, projectId, grantId,
    })).resolves.toBe(false);
  });

  it("rejects malformed authorization IDs before querying", async () => {
    const client = createClient([]);
    await expect(hasActiveUnrealBridgeProjectDiscoveryGrant(client.asClient, {
      tenantId, deviceId: "bad", projectId, grantId,
    })).rejects.toThrow("valid scoped IDs");
    expect(client.query).not.toHaveBeenCalled();
  });
});


describe("Unreal bridge nonce retention", () => {
  it("prunes only a bounded batch of expired nonce rows", async () => {
    const client = createClient([{ device_id: deviceId }, { device_id: deviceId }], 2);
    await expect(pruneExpiredUnrealBridgeNonces(client.asClient, 250)).resolves.toBe(2);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("expires_at <= now()");
    expect(sql).toContain("FOR UPDATE SKIP LOCKED");
    expect(sql).toContain("ORDER BY expires_at ASC");
    expect(sql).toContain("DELETE FROM app.unreal_bridge_request_nonces");
    expect(values).toEqual([250]);
  });

  it("returns zero when no expired nonce rows are available", async () => {
    const client = createClient([], 0);
    await expect(pruneExpiredUnrealBridgeNonces(client.asClient)).resolves.toBe(0);
  });

  it("rejects invalid or excessive cleanup batch sizes before querying", async () => {
    const client = createClient([]);
    for (const batchSize of [0, -1, 1.5, Number.NaN, 5_001]) {
      await expect(pruneExpiredUnrealBridgeNonces(client.asClient, batchSize)).rejects.toThrow(RangeError);
    }
    expect(client.query).not.toHaveBeenCalled();
  });
});


describe("Unreal bridge device revocation", () => {
  it("revokes a device, its registered projects, and their grants atomically", async () => {
    const client = createClient([{ id: deviceId }], 1);
    await expect(revokeUnrealBridgeDevice(client.asClient, tenantId, deviceId)).resolves.toBe(true);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("UPDATE app.unreal_bridge_devices");
    expect(sql).toContain("UPDATE app.unreal_bridge_projects");
    expect(sql).toContain("UPDATE app.unreal_bridge_project_grants");
    expect(sql).toContain("status = 'revoked'");
    expect(sql).toContain("revoked_at = now()");
    expect(values).toEqual([tenantId, deviceId]);
  });

  it("returns false for an already revoked or missing device", async () => {
    const client = createClient([], 0);
    await expect(revokeUnrealBridgeDevice(client.asClient, tenantId, deviceId)).resolves.toBe(false);
  });

  it("rejects malformed tenant or device identifiers before querying", async () => {
    const client = createClient([]);
    await expect(revokeUnrealBridgeDevice(client.asClient, "bad", deviceId)).rejects.toThrow("valid tenant and device");
    await expect(revokeUnrealBridgeDevice(client.asClient, tenantId, "bad")).rejects.toThrow("valid tenant and device");
    expect(client.query).not.toHaveBeenCalled();
  });
});


describe("Unreal bridge local project registration", () => {
  it("stores only tenant-scoped project metadata for an active device", async () => {
    const client = createClient([{ projectId, displayName: "My Unreal Game" }], 1);
    await expect(registerUnrealBridgeProject(client.asClient, {
      tenantId, deviceId, projectId, displayName: "My Unreal Game",
    })).resolves.toEqual({ projectId, displayName: "My Unreal Game" });
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("INSERT INTO app.unreal_bridge_projects");
    expect(sql).toContain("device.status = 'active'");
    expect(sql).toContain("tenant.status = 'active'");
    expect(sql).toContain("membership.status = 'active'");
    expect(sql).not.toContain("project_path");
    expect(values).toEqual([projectId, tenantId, deviceId, "My Unreal Game"]);
  });

  it("returns null when the device is no longer active", async () => {
    const client = createClient([], 0);
    await expect(registerUnrealBridgeProject(client.asClient, {
      tenantId, deviceId, projectId, displayName: "My Unreal Game",
    })).resolves.toBeNull();
  });

  it("rejects invalid IDs and display names before querying", async () => {
    const client = createClient([]);
    for (const displayName of ["", " leading", "trailing ", "bad\u000aname", "x".repeat(161)]) {
      await expect(registerUnrealBridgeProject(client.asClient, {
        tenantId, deviceId, projectId, displayName,
      })).rejects.toThrow("registration input is invalid");
    }
    await expect(registerUnrealBridgeProject(client.asClient, {
      tenantId, deviceId: "bad", projectId, displayName: "My Unreal Game",
    })).rejects.toThrow("registration input is invalid");
    expect(client.query).not.toHaveBeenCalled();
  });
});

describe("Unreal bridge device inventory", () => {
  it("returns bounded active device summaries without exposing public keys", async () => {
    const client = createClient([{
      deviceId,
      displayName: "Build workstation",
      createdAt: "1800000000000",
      lastSeenAt: null,
      activeProjectCount: 2,
    }]);
    await expect(listActiveUnrealBridgeDevices(client.asClient, tenantId)).resolves.toEqual([{
      deviceId,
      displayName: "Build workstation",
      createdAt: 1_800_000_000_000,
      lastSeenAt: null,
      activeProjectCount: 2,
    }]);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("device.status = 'active'");
    expect(sql).toContain("tenant.status = 'active'");
    expect(sql).toContain("LIMIT 100");
    expect(sql).toContain("activeProjectCount");
    expect(sql).not.toContain("public_key_pem");
    expect(values).toEqual([tenantId]);
  });

  it("rejects malformed stored inventory rows", async () => {
    const client = createClient([{
      deviceId: "bad",
      displayName: "Build workstation",
      createdAt: "1800000000000",
      lastSeenAt: null,
      activeProjectCount: 0,
    }]);
    await expect(listActiveUnrealBridgeDevices(client.asClient, tenantId)).rejects.toThrow("inventory is malformed");
  });

  it("rejects invalid tenant scope before querying", async () => {
    const client = createClient([]);
    await expect(listActiveUnrealBridgeDevices(client.asClient, "bad")).rejects.toThrow("valid tenant");
    expect(client.query).not.toHaveBeenCalled();
  });
});

describe("Unreal bridge project inventory", () => {
  it("returns bounded active project metadata and grant counts without paths or keys", async () => {
    const client = createClient([{
      projectId,
      deviceId,
      deviceName: "Build workstation",
      displayName: "My Unreal Game",
      registeredAt: "1800000000000",
      activeGrantCount: 0,
      discoveryGrantId: null,
    }]);
    await expect(listActiveUnrealBridgeProjects(client.asClient, tenantId)).resolves.toEqual([{
      projectId,
      deviceId,
      deviceName: "Build workstation",
      displayName: "My Unreal Game",
      registeredAt: 1_800_000_000_000,
      activeGrantCount: 0,
      discoveryGrantId: null,
    }]);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("project.status = 'active'");
    expect(sql).toContain("device.status = 'active'");
    expect(sql).toContain("tenant.status = 'active'");
    expect(sql).toContain("LIMIT 200");
    expect(sql).toContain("activeGrantCount");
    expect(sql).not.toContain("public_key_pem");
    expect(sql).not.toContain("project_path");
    expect(values).toEqual([tenantId]);
  });

  it("rejects malformed stored project inventory rows", async () => {
    const client = createClient([{
      projectId: "bad",
      deviceId,
      deviceName: "Build workstation",
      displayName: "My Unreal Game",
      registeredAt: "1800000000000",
      activeGrantCount: 0,
    }]);
    await expect(listActiveUnrealBridgeProjects(client.asClient, tenantId))
      .rejects.toThrow("project inventory is malformed");
  });

  it("rejects invalid tenant scope before querying", async () => {
    const client = createClient([]);
    await expect(listActiveUnrealBridgeProjects(client.asClient, "bad"))
      .rejects.toThrow("valid tenant");
    expect(client.query).not.toHaveBeenCalled();
  });
});


describe("Unreal bridge owner-managed discovery grants", () => {
  it("locks the project scope and creates a permanent read-only discovery grant", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ device_id: deviceId }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: grantId }], rowCount: 1 });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    await expect(grantUnrealBridgeProjectDiscovery(client, {
      tenantId, projectId, grantId, grantedBySubject: "owner-subject",
    })).resolves.toBe(grantId);
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0]?.[0]).toContain("membership.role IN ('owner', 'admin')");
    expect(query.mock.calls[0]?.[0]).toContain("FOR UPDATE OF project, device, tenant, membership");
    expect(query.mock.calls[1]?.[0]).toContain("expires_at <= now()");
    expect(query.mock.calls[2]?.[0]).toContain("'project:discover'");
    expect(query.mock.calls[2]?.[0]).toContain("ON CONFLICT (tenant_id, project_id, device_id, capability)");
  });

  it("returns the existing active grant without creating duplicates", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ device_id: deviceId }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: grantId }], rowCount: 1 });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    await expect(grantUnrealBridgeProjectDiscovery(client, {
      tenantId, projectId, grantId: "50000000-0000-4000-8000-000000000005",
      grantedBySubject: "owner-subject",
    })).resolves.toBe(grantId);
  });

  it("does not grant a project outside an active owner/admin scope", async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    await expect(grantUnrealBridgeProjectDiscovery(client, {
      tenantId, projectId, grantId, grantedBySubject: "member-subject",
    })).resolves.toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("revokes only the requested discovery grant under owner/admin membership", async () => {
    const client = createClient([{ id: grantId }], 1);
    await expect(revokeUnrealBridgeProjectDiscovery(
      client.asClient, tenantId, projectId, grantId, "owner-subject",
    )).resolves.toBe(true);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("grant_record.capability = 'project:discover'");
    expect(sql).toContain("membership.role IN ('owner', 'admin')");
    expect(sql).toContain("grant_record.status = 'active'");
    expect(values).toEqual([tenantId, projectId, grantId, "owner-subject"]);
  });

  it("rejects malformed grant and revocation inputs before querying", async () => {
    const client = createClient([]);
    await expect(grantUnrealBridgeProjectDiscovery(client.asClient, {
      tenantId, projectId: "bad", grantId, grantedBySubject: "owner",
    })).rejects.toThrow("grant input is invalid");
    await expect(revokeUnrealBridgeProjectDiscovery(
      client.asClient, tenantId, projectId, "bad", "owner",
    )).rejects.toThrow("revocation input is invalid");
    expect(client.query).not.toHaveBeenCalled();
  });
});

describe("Unreal bridge device-scoped project discovery", () => {
  it("returns only bounded metadata for an active project registered by the paired device", async () => {
    const client = createClient([{
      projectId,
      deviceId,
      displayName: "My Unreal Game",
      registeredAt: "1800000000000",
    }]);
    await expect(findActiveUnrealBridgeProjectForDevice(
      client.asClient,
      tenantId,
      deviceId,
      projectId,
    )).resolves.toEqual({
      projectId,
      deviceId,
      displayName: "My Unreal Game",
      registeredAt: 1_800_000_000_000,
    });
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, string[]];
    expect(sql).toContain("project.status = 'active'");
    expect(sql).toContain("device.status = 'active'");
    expect(sql).toContain("tenant.status = 'active'");
    expect(sql).not.toContain("project_path");
    expect(sql).not.toContain("public_key_pem");
    expect(values).toEqual([tenantId, projectId, deviceId]);
  });

  it("returns null when the project is not registered to that device", async () => {
    const client = createClient([], 0);
    await expect(findActiveUnrealBridgeProjectForDevice(
      client.asClient,
      tenantId,
      deviceId,
      projectId,
    )).resolves.toBeNull();
  });

  it("rejects invalid scope and malformed stored metadata", async () => {
    const invalid = createClient([]);
    await expect(findActiveUnrealBridgeProjectForDevice(
      invalid.asClient,
      "bad",
      deviceId,
      projectId,
    )).rejects.toThrow("valid scoped IDs");
    expect(invalid.query).not.toHaveBeenCalled();

    const malformed = createClient([{
      projectId,
      deviceId,
      displayName: "bad\nname",
      registeredAt: "1800000000000",
    }]);
    await expect(findActiveUnrealBridgeProjectForDevice(
      malformed.asClient,
      tenantId,
      deviceId,
      projectId,
    )).rejects.toThrow("metadata is malformed");
  });
});
