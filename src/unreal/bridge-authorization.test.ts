import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import { createUnrealBridgeDeviceKeyPair, signUnrealBridgeRequest } from "./bridge-auth.js";
import {
  authorizeUnrealBridgeCompanionRequest,
  authorizeUnrealBridgeRequest,
} from "./bridge-authorization.js";
import type { UnrealBridgeV2Request } from "./bridge-protocol-v2.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const deviceId = "20000000-0000-4000-8000-000000000002";
const projectId = "30000000-0000-4000-8000-000000000003";
const grantId = "40000000-0000-4000-8000-000000000004";
const now = 1_800_000_000_000;

function request(command: "capabilities" | "discover-registered-project" = "discover-registered-project"): UnrealBridgeV2Request {
  const common = {
    protocolVersion: 2 as const,
    requestId: "a31e6c90-4d21-4b76-8c2a-9f10d3e5b7c8",
    deviceId,
    issuedAt: now,
    expiresAt: now + 30_000,
    nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-",
  };
  return command === "capabilities"
    ? { ...common, command }
    : { ...common, command, projectId, grantId };
}

function pollRequest(tenant = tenantId): Extract<UnrealBridgeV2Request, { command: "poll-commands" }> {
  return {
    protocolVersion: 2,
    requestId: "c31e6c90-4d21-4b76-8c2a-9f10d3e5b7ca",
    deviceId,
    tenantId: tenant,
    issuedAt: now,
    expiresAt: now + 30_000,
    nonce: "0123456789abcdefghijklmnopqrstuvwxyz_-",
    command: "poll-commands",
  };
}

function registrationRequest(overrides: Partial<Extract<UnrealBridgeV2Request, { command: "register-project" }>> = {}): Extract<UnrealBridgeV2Request, { command: "register-project" }> {
  return {
    protocolVersion: 2,
    requestId: "b31e6c90-4d21-4b76-8c2a-9f10d3e5b7c9",
    deviceId,
    tenantId,
    issuedAt: now,
    expiresAt: now + 30_000,
    nonce: "zyxwvutsrqponmlkjihgfedcba9876543210_-",
    command: "register-project",
    displayName: "My Unreal Game",
    ...overrides,
  };
}

function client(responses: Array<{ rows?: unknown[]; rowCount?: number | null }>) {
  const queue = [...responses];
  const query = vi.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error("Unexpected database query");
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? 0 };
  });
  return { query, asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient };
}

describe("authorizeUnrealBridgeCompanionRequest", () => {
  it("authenticates a paired device without a browser token and allows project registration", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(registrationRequest(), keys.privateKeyPem);
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem, userSubject: "user-subject-1" }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
      { rows: [{ id: deviceId }], rowCount: 1 },
    ]);
    await expect(authorizeUnrealBridgeCompanionRequest(db.asClient, tenantId, signed, now))
      .resolves.toEqual({ ok: true, request: signed.request });
    expect(db.query).toHaveBeenCalledTimes(3);
  });

  it("authorizes a signed command poll only for its paired tenant", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const pollRequest: Extract<UnrealBridgeV2Request, { command: "poll-commands" }> = {
      protocolVersion: 2,
      requestId: "b31e6c90-4d21-4b76-8c2a-9f10d3e5b7c9",
      deviceId,
      tenantId,
      issuedAt: now,
      expiresAt: now + 30_000,
      nonce: "zyxwvutsrqponmlkjihgfedcba9876543210_-",
      command: "poll-commands",
    };
    const signed = signUnrealBridgeRequest(pollRequest, keys.privateKeyPem);
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem, userSubject: "user-subject-1" }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
      { rows: [{ id: deviceId }], rowCount: 1 },
    ]);
    await expect(authorizeUnrealBridgeCompanionRequest(db.asClient, tenantId, signed, now))
      .resolves.toEqual({ ok: true, request: pollRequest });
    expect(db.query).toHaveBeenCalledTimes(3);

    const wrongTenant = signUnrealBridgeRequest({
      ...pollRequest,
      tenantId: "50000000-0000-4000-8000-000000000005",
    }, keys.privateKeyPem);
    const mismatch = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem, userSubject: "user-subject-1" }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
    ]);
    await expect(authorizeUnrealBridgeCompanionRequest(mismatch.asClient, tenantId, wrongTenant, now))
      .resolves.toEqual({ ok: false, reason: "invalid_tenant" });
  });

  it("rejects a registration signed for another tenant", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(
      registrationRequest({ tenantId: "50000000-0000-4000-8000-000000000005" }),
      keys.privateKeyPem,
    );
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem, userSubject: "user-subject-1" }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
    ]);
    await expect(authorizeUnrealBridgeCompanionRequest(db.asClient, tenantId, signed, now))
      .resolves.toEqual({ ok: false, reason: "invalid_tenant" });
  });

  it("authenticates tenant-bound command polling without a project grant", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(pollRequest(), keys.privateKeyPem);
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem, userSubject: "user-subject-1" }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
      { rows: [{ id: deviceId }], rowCount: 1 },
    ]);
    await expect(authorizeUnrealBridgeCompanionRequest(db.asClient, tenantId, signed, now))
      .resolves.toEqual({ ok: true, request: signed.request });
    expect(db.query).toHaveBeenCalledTimes(3);
  });

  it("rejects a command poll signed for another tenant", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(pollRequest("50000000-0000-4000-8000-000000000005"), keys.privateKeyPem);
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem, userSubject: "user-subject-1" }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
    ]);
    await expect(authorizeUnrealBridgeCompanionRequest(db.asClient, tenantId, signed, now))
      .resolves.toEqual({ ok: false, reason: "invalid_tenant" });
  });

  it("rejects a device revoked between identity lookup and authenticated heartbeat", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(pollRequest(), keys.privateKeyPem);
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem, userSubject: "user-subject-1" }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(authorizeUnrealBridgeCompanionRequest(db.asClient, tenantId, signed, now))
      .resolves.toEqual({ ok: false, reason: "device_not_authorized" });
    expect(db.query).toHaveBeenCalledTimes(3);
  });

  it("does not refresh last-seen for an invalid companion signature", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const valid = signUnrealBridgeRequest(pollRequest(), keys.privateKeyPem);
    const tampered = { ...valid, signature: "A".repeat(86) };
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem, userSubject: "user-subject-1" }], rowCount: 1 },
    ]);
    await expect(authorizeUnrealBridgeCompanionRequest(db.asClient, tenantId, tampered, now))
      .resolves.toEqual({ ok: false, reason: "invalid_signature" });
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("denies inactive or revoked device identities before signature processing", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(registrationRequest(), keys.privateKeyPem);
    const db = client([{ rows: [], rowCount: 0 }]);
    await expect(authorizeUnrealBridgeCompanionRequest(db.asClient, tenantId, signed, now))
      .resolves.toEqual({ ok: false, reason: "device_not_authorized" });
    expect(db.query).toHaveBeenCalledTimes(1);
  });
});

describe("authorizeUnrealBridgeRequest", () => {
  it("authenticates the device, consumes a nonce, and checks the exact project grant", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(request(), keys.privateKeyPem);
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
      { rows: [{ id: grantId }], rowCount: 1 },
    ]);
    await expect(authorizeUnrealBridgeRequest(db.asClient, tenantId, "user-subject-1", signed, now))
      .resolves.toEqual({ ok: true, request: signed.request });
    expect(db.query).toHaveBeenCalledTimes(3);
  });

  it("allows capabilities for an active paired device without a project grant", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(request("capabilities"), keys.privateKeyPem);
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
    ]);
    await expect(authorizeUnrealBridgeRequest(db.asClient, tenantId, "user-subject-1", signed, now))
      .resolves.toEqual({ ok: true, request: signed.request });
    expect(db.query).toHaveBeenCalledTimes(2);
  });

  it("denies an unpaired, revoked, or tenant-inactive device", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(request(), keys.privateKeyPem);
    const db = client([{ rows: [], rowCount: 0 }]);
    await expect(authorizeUnrealBridgeRequest(db.asClient, tenantId, "user-subject-1", signed, now))
      .resolves.toEqual({ ok: false, reason: "device_not_authorized" });
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("denies missing, revoked, expired, or mismatched project grants", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(request(), keys.privateKeyPem);
    const db = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem }], rowCount: 1 },
      { rows: [{ device_id: deviceId }], rowCount: 1 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(authorizeUnrealBridgeRequest(db.asClient, tenantId, "user-subject-1", signed, now))
      .resolves.toEqual({ ok: false, reason: "grant_denied" });
  });

  it("rejects invalid signatures before claiming a nonce", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const otherKeys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(request(), otherKeys.privateKeyPem);
    const db = client([{ rows: [{ publicKeyPem: keys.publicKeyPem }], rowCount: 1 }]);
    await expect(authorizeUnrealBridgeRequest(db.asClient, tenantId, "user-subject-1", signed, now))
      .resolves.toEqual({ ok: false, reason: "invalid_signature" });
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("fails closed on replay and database outages", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(request(), keys.privateKeyPem);
    const replay = client([
      { rows: [{ publicKeyPem: keys.publicKeyPem }], rowCount: 1 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(authorizeUnrealBridgeRequest(replay.asClient, tenantId, "user-subject-1", signed, now))
      .resolves.toEqual({ ok: false, reason: "replayed_request" });

    const unavailable = client([]);
    unavailable.query.mockRejectedValue(new Error("database unavailable"));
    await expect(authorizeUnrealBridgeRequest(unavailable.asClient, tenantId, "user-subject-1", signed, now))
      .resolves.toEqual({ ok: false, reason: "storage_unavailable" });
  });

  it("rejects malformed tenant and envelope inputs before database access", async () => {
    const db = client([]);
    await expect(authorizeUnrealBridgeRequest(db.asClient, "bad", "user-subject-1", {}, now))
      .resolves.toEqual({ ok: false, reason: "invalid_tenant" });
    await expect(authorizeUnrealBridgeRequest(db.asClient, tenantId, "user-subject-1", {}, now))
      .resolves.toEqual({ ok: false, reason: "invalid_envelope" });
    expect(db.query).not.toHaveBeenCalled();
  });
});
