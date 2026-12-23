import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  completeUnrealBridgePairingSession,
  createUnrealBridgePairingSession,
  lockPendingUnrealBridgePairingSession,
  recordUnrealBridgePairingFailure,
} from "./unreal-bridge-pairing.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const sessionId = "92000000-0000-4000-8000-000000000011";
const tenantId = "91000000-0000-4000-8000-000000000011";
const deviceId = "93000000-0000-4000-8000-000000000011";
const now = 1_800_000_000_000;
const publicKeyPem = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
const rsaPublicKeyPem = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" }).toString();

function createClient(rows: unknown[] = [], rowCount = rows.length) {
  const query = vi.fn(async () => ({ rows, rowCount }));
  return { query, asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient };
}

const validInput = {
  sessionId,
  tenantId,
  userSubject: "pairing-owner",
  secretHash: Buffer.alloc(32, 7),
  challenge: "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG",
  deviceName: "Desktop companion",
  expiresAt: now + 5 * 60 * 1000,
};

describe("Unreal bridge pairing persistence", () => {
  it("persists only the hash and bounded session metadata", async () => {
    const client = createClient();
    await expect(createUnrealBridgePairingSession(client.asClient, validInput, now)).resolves.toBeUndefined();
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("INSERT INTO app.unreal_bridge_pairing_sessions");
    expect(sql).toContain("secret_hash");
    expect(sql).not.toContain("pairing_secret");
    expect(values).toEqual([
      sessionId, tenantId, "pairing-owner", validInput.secretHash,
      validInput.challenge, "Desktop companion", validInput.expiresAt,
    ]);
  });

  it("rejects invalid or overlong session inputs before querying", async () => {
    const client = createClient();
    const invalid = [
      { ...validInput, sessionId: "bad" },
      { ...validInput, tenantId: "bad" },
      { ...validInput, userSubject: "" },
      { ...validInput, secretHash: Buffer.alloc(31) },
      { ...validInput, challenge: "bad" },
      { ...validInput, deviceName: " padded " },
      { ...validInput, expiresAt: now },
      { ...validInput, expiresAt: now + 5 * 60 * 1000 + 1 },
    ];
    for (const input of invalid) {
      await expect(createUnrealBridgePairingSession(client.asClient, input, now)).rejects.toThrow("input is invalid");
    }
    expect(client.query).not.toHaveBeenCalled();
  });

  it("locks and returns only an unexpired pending session", async () => {
    const row = {
      sessionId, tenantId, userSubject: "pairing-owner", secretHash: validInput.secretHash,
      challenge: validInput.challenge, deviceName: validInput.deviceName,
      expiresAt: String(validInput.expiresAt), failedAttempts: 1,
    };
    const client = createClient([row]);
    await expect(lockPendingUnrealBridgePairingSession(client.asClient, sessionId, now)).resolves.toEqual({
      ...row, expiresAt: validInput.expiresAt,
    });
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("status = 'pending'");
    expect(sql).toContain("expires_at >");
    expect(sql).toContain("FOR UPDATE");
    expect(values).toEqual([sessionId, now, 5]);
  });

  it("returns null for missing, consumed, expired, or locked sessions", async () => {
    const client = createClient([]);
    await expect(lockPendingUnrealBridgePairingSession(client.asClient, sessionId, now)).resolves.toBeNull();
  });

  it("increments failed attempts and returns the new count", async () => {
    const client = createClient([{ failedAttempts: 3 }], 1);
    await expect(recordUnrealBridgePairingFailure(client.asClient, sessionId)).resolves.toBe(3);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("failed_attempts = failed_attempts + 1");
    expect(sql).toContain("THEN 'locked'");
    expect(values).toEqual([sessionId, 5]);
  });

  it("returns zero when a failed attempt cannot update a closed session", async () => {
    const client = createClient([], 0);
    await expect(recordUnrealBridgePairingFailure(client.asClient, sessionId)).resolves.toBe(0);
  });

  it("atomically consumes a pending session and inserts the paired device", async () => {
    const client = createClient([{ id: deviceId }], 1);
    await expect(completeUnrealBridgePairingSession(client.asClient, {
      sessionId, deviceId, publicKeyPem,
    }, now)).resolves.toBe(deviceId);
    const [sql, values] = client.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("UPDATE app.unreal_bridge_pairing_sessions");
    expect(sql).toContain("status = 'consumed'");
    expect(sql).toContain("INSERT INTO app.unreal_bridge_devices");
    expect(sql).toContain("display_name");
    expect(sql).toContain("consumed.device_name");
    expect(sql).toContain("expires_at >");
    expect(values).toEqual([sessionId, deviceId, publicKeyPem, now, 5]);
  });

  it("does not register a device if the session was already claimed", async () => {
    const client = createClient([], 0);
    await expect(completeUnrealBridgePairingSession(client.asClient, {
      sessionId, deviceId, publicKeyPem,
    }, now)).resolves.toBeNull();
  });

  it("rejects malformed completion data before querying", async () => {
    const client = createClient();
    await expect(completeUnrealBridgePairingSession(client.asClient, {
      sessionId: "bad", deviceId, publicKeyPem,
    }, now)).rejects.toThrow("completion input is invalid");
    await expect(completeUnrealBridgePairingSession(client.asClient, {
      sessionId, deviceId, publicKeyPem: "not a key",
    }, now)).rejects.toThrow("completion input is invalid");
    await expect(completeUnrealBridgePairingSession(client.asClient, {
      sessionId, deviceId, publicKeyPem: rsaPublicKeyPem,
    }, now)).rejects.toThrow("completion input is invalid");
    expect(client.query).not.toHaveBeenCalled();
  });
});
