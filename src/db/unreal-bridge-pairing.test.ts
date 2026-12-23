import { describe, expect, it, vi } from "vitest";
import {
  completeUnrealBridgePairing,
  insertUnrealBridgePairingChallenge,
} from "./unreal-bridge-pairing.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const pairingId = "20000000-0000-4000-8000-000000000002";
const deviceId = "30000000-0000-4000-8000-000000000003";
const challengeHash = "a".repeat(64);
const publicKeyPem = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA
-----END PUBLIC KEY-----`;

function createClient(rows: unknown[] = [], rowCount = rows.length) {
  const query = vi.fn(async () => ({ rows, rowCount }));
  return {
    query,
    asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient,
  };
}

describe("Unreal bridge pairing database operations", () => {
  it("stores only a challenge hash with tenant and user scope", async () => {
    const client = createClient();
    await expect(insertUnrealBridgePairingChallenge(client.asClient, {
      id: pairingId,
      tenantId,
      userSubject: "pairing-owner",
      challengeHash,
      expiresAt: Date.now() + 5 * 60 * 1000,
    })).resolves.toBeUndefined();
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("app.unreal_bridge_pairing_challenges");
    expect(sql).not.toContain("challenge_secret");
    expect(values).toEqual([pairingId, tenantId, "pairing-owner", challengeHash, expect.any(Number)]);
  });

  it("atomically claims a challenge and inserts the paired device", async () => {
    const client = createClient([{ id: deviceId }], 1);
    await expect(completeUnrealBridgePairing(client.asClient, {
      pairingId, tenantId, userSubject: "pairing-owner", challengeHash, deviceId, publicKeyPem,
    })).resolves.toBe(true);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("consumed_at IS NULL");
    expect(sql).toContain("expires_at > now()");
    expect(sql).toContain("INSERT INTO app.unreal_bridge_devices");
    expect(values).toEqual([pairingId, tenantId, "pairing-owner", challengeHash, deviceId, publicKeyPem]);
  });

  it("returns false for expired, consumed, mismatched, or missing challenges", async () => {
    const client = createClient([], 0);
    await expect(completeUnrealBridgePairing(client.asClient, {
      pairingId, tenantId, userSubject: "pairing-owner", challengeHash, deviceId, publicKeyPem,
    })).resolves.toBe(false);
  });

  it("rejects malformed scope and keys before querying", async () => {
    const client = createClient();
    await expect(completeUnrealBridgePairing(client.asClient, {
      pairingId, tenantId: "bad", userSubject: "pairing-owner", challengeHash, deviceId, publicKeyPem,
    })).rejects.toThrow("invalid");
    await expect(completeUnrealBridgePairing(client.asClient, {
      pairingId, tenantId, userSubject: "pairing-owner", challengeHash, deviceId, publicKeyPem: "not a key",
    })).rejects.toThrow("invalid");
    expect(client.query).not.toHaveBeenCalled();
  });
});
