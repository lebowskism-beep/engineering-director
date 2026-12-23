import { describe, expect, it, vi } from "vitest";
import {
  consumeUnrealBridgeNonce,
  findActiveUnrealBridgeDeviceIdentity,
  findActiveUnrealBridgeDevicePublicKey,
  hasActiveUnrealBridgeProjectDiscoveryGrant,
  listActiveUnrealBridgeDevices,
  listActiveUnrealBridgeProjects,
  pruneExpiredUnrealBridgeNonces,
  registerUnrealBridgeProject,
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
    expect(sql).toContain("FOR SHARE OF device, tenant, membership");
    expect(values).toEqual([tenantId, deviceId]);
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
    }]);
    await expect(listActiveUnrealBridgeProjects(client.asClient, tenantId)).resolves.toEqual([{
      projectId,
      deviceId,
      deviceName: "Build workstation",
      displayName: "My Unreal Game",
      registeredAt: 1_800_000_000_000,
      activeGrantCount: 0,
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
