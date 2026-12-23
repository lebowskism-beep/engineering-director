import { describe, expect, it, vi } from "vitest";
import {
  createUnrealBridgeDeviceKeyPair,
  signUnrealBridgeRequest,
  verifyUnrealBridgeSignedRequest,
} from "./bridge-auth.js";
import type { UnrealBridgeV2Request } from "./bridge-protocol-v2.js";

const deviceId = "2f8a7c30-3f12-4a8e-9b21-8e5a6c2d14f0";
const projectId = "c21f6a70-0d84-4e36-9a62-7b8c0d1e2f30";
const grantId = "d31f6a70-0d84-4e36-9a62-7b8c0d1e2f30";
const now = 1_800_000_000_000;

function projectRequest(overrides: Partial<Extract<UnrealBridgeV2Request, { command: "discover-registered-project" }>> = {}): Extract<UnrealBridgeV2Request, { command: "discover-registered-project" }> {
  return {
    protocolVersion: 2,
    requestId: "a31e6c90-4d21-4b76-8c2a-9f10d3e5b7c8",
    deviceId,
    projectId,
    grantId,
    issuedAt: now,
    expiresAt: now + 30_000,
    nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-",
    command: "discover-registered-project",
    ...overrides,
  };
}

function commandResultRequest(): Extract<UnrealBridgeV2Request, { command: "report-command-result" }> {
  return {
    protocolVersion: 2,
    requestId: "c31e6c90-4d21-4b76-8c2a-9f10d3e5b7ca",
    deviceId,
    commandId: "e31f6a70-0d84-4e36-9a62-7b8c0d1e2f31",
    projectId,
    grantId,
    issuedAt: now,
    expiresAt: now + 30_000,
    nonce: "0123456789abcdefghijklmnopqrstuvwxyz_-",
    command: "report-command-result",
    outcome: {
      status: "completed",
      report: {
        displayName: "My Unreal Game",
        fileVersion: 3,
        engineAssociation: "5.4",
        moduleNames: ["Game"],
        pluginNames: ["ModelingTools"],
        localProjectLinked: true,
        descriptorValidated: true,
        metadataOnly: true,
      },
    },
  };
}

function registrationRequest(): Extract<UnrealBridgeV2Request, { command: "register-project" }> {
  return {
    protocolVersion: 2,
    requestId: "b31e6c90-4d21-4b76-8c2a-9f10d3e5b7c9",
    deviceId,
    issuedAt: now,
    expiresAt: now + 30_000,
    nonce: "zyxwvutsrqponmlkjihgfedcba9876543210_-",
    command: "register-project",
    tenantId: "10000000-0000-4000-8000-000000000001",
    displayName: "My Unreal Game",
  };
}

function capabilitiesRequest(): Extract<UnrealBridgeV2Request, { command: "capabilities" }> {
  return {
    protocolVersion: 2,
    requestId: "a31e6c90-4d21-4b76-8c2a-9f10d3e5b7c8",
    deviceId,
    issuedAt: now,
    expiresAt: now + 30_000,
    nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-",
    command: "capabilities",
  };
}

describe("authenticated Unreal bridge v2 requests", () => {
  it("creates an Ed25519 device key pair", () => {
    const pair = createUnrealBridgeDeviceKeyPair();
    expect(pair.privateKeyPem).toContain("PRIVATE KEY");
    expect(pair.publicKeyPem).toContain("PUBLIC KEY");
  });

  it("authenticates a signed registered-project request and consumes its nonce", async () => {
    const request = projectRequest();
    const keys = createUnrealBridgeDeviceKeyPair();
    const value = signUnrealBridgeRequest(request, keys.privateKeyPem);
    const consumeNonce = vi.fn(async () => true);
    await expect(verifyUnrealBridgeSignedRequest(value, keys.publicKeyPem, consumeNonce, now)).resolves.toEqual({
      ok: true, request,
    });
    expect(consumeNonce).toHaveBeenCalledWith({
      deviceId, nonce: request.nonce, expiresAt: request.expiresAt,
    });
  });

  it("signs and verifies the project display name as part of the device request", async () => {
    const request = registrationRequest();
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(request, keys.privateKeyPem);
    await expect(verifyUnrealBridgeSignedRequest(
      signed, keys.publicKeyPem, async () => true, now,
    )).resolves.toEqual({ ok: true, request });

    const tampered = {
      ...signed,
      request: { ...signed.request, displayName: "Different Project" },
    };
    await expect(verifyUnrealBridgeSignedRequest(
      tampered, keys.publicKeyPem, async () => true, now,
    )).resolves.toMatchObject({ ok: false, reason: "invalid_signature" });
  });

  it("signs and verifies a tenant-bound command poll request", async () => {
    const request: Extract<UnrealBridgeV2Request, { command: "poll-commands" }> = {
      protocolVersion: 2,
      requestId: "b31e6c90-4d21-4b76-8c2a-9f10d3e5b7c9",
      deviceId,
      tenantId: "10000000-0000-4000-8000-000000000001",
      issuedAt: now,
      expiresAt: now + 30_000,
      nonce: "zyxwvutsrqponmlkjihgfedcba9876543210_-",
      command: "poll-commands",
    };
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(request, keys.privateKeyPem);
    await expect(verifyUnrealBridgeSignedRequest(signed, keys.publicKeyPem, async () => true, now))
      .resolves.toEqual({ ok: true, request });
    const tampered = { ...signed, request: { ...signed.request, tenantId: "50000000-0000-4000-8000-000000000005" } };
    await expect(verifyUnrealBridgeSignedRequest(tampered, keys.publicKeyPem, async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_signature" });
  });

  it("authenticates a capabilities request without a project grant", async () => {
    const request = capabilitiesRequest();
    const keys = createUnrealBridgeDeviceKeyPair();
    const value = signUnrealBridgeRequest(request, keys.privateKeyPem);
    await expect(verifyUnrealBridgeSignedRequest(value, keys.publicKeyPem, async () => true, now))
      .resolves.toEqual({ ok: true, request });
  });

  it("signs the exact command, project, grant, and metadata-only result", async () => {
    const request = commandResultRequest();
    if (request.outcome.status !== "completed") {
      throw new Error("Expected a completed command result fixture.");
    }
    const keys = createUnrealBridgeDeviceKeyPair();
    const signed = signUnrealBridgeRequest(request, keys.privateKeyPem);
    await expect(verifyUnrealBridgeSignedRequest(
      signed, keys.publicKeyPem, async () => true, now,
    )).resolves.toEqual({ ok: true, request });

    if (request.outcome.status !== "completed") throw new Error("Expected completed report outcome.");
    const tampered = {
      ...signed,
      request: {
        ...signed.request,
        outcome: {
          status: "completed",
          report: { ...request.outcome.report, displayName: "Different Game" },
        },
      },
    };
    await expect(verifyUnrealBridgeSignedRequest(
      tampered, keys.publicKeyPem, async () => true, now,
    )).resolves.toMatchObject({ ok: false, reason: "invalid_signature" });
  });

  it("rejects a modified request and does not consume its nonce", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const value = signUnrealBridgeRequest(projectRequest(), keys.privateKeyPem);
    const consumeNonce = vi.fn(async () => true);
    const tampered = {
      ...value,
      request: { ...value.request, projectId: "e31f6a70-0d84-4e36-9a62-7b8c0d1e2f30" },
    };
    await expect(verifyUnrealBridgeSignedRequest(tampered, keys.publicKeyPem, consumeNonce, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_signature" });
    expect(consumeNonce).not.toHaveBeenCalled();
  });

  it("rejects incorrect keys and malformed envelopes", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const wrongKeys = createUnrealBridgeDeviceKeyPair();
    const value = signUnrealBridgeRequest(projectRequest(), keys.privateKeyPem);
    await expect(verifyUnrealBridgeSignedRequest(value, wrongKeys.publicKeyPem, async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_signature" });
    await expect(verifyUnrealBridgeSignedRequest({ ...value, extra: true }, keys.publicKeyPem, async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });
    await expect(verifyUnrealBridgeSignedRequest(value, "not a key", async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_public_key" });
  });

  it("rejects expired, future-dated, and excessively long-lived requests before nonce storage", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const consumeNonce = vi.fn(async () => true);
    for (const request of [
      projectRequest({ expiresAt: now }),
      projectRequest({ issuedAt: now + 60_000, expiresAt: now + 90_000 }),
      projectRequest({ expiresAt: now + 6 * 60_000 }),
    ]) {
      const value = signUnrealBridgeRequest(request, keys.privateKeyPem);
      await expect(verifyUnrealBridgeSignedRequest(value, keys.publicKeyPem, consumeNonce, now))
        .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });
    }
    expect(consumeNonce).not.toHaveBeenCalled();
  });

  it("rejects replayed nonces and fails closed when durable replay storage is unavailable", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const value = signUnrealBridgeRequest(projectRequest(), keys.privateKeyPem);
    await expect(verifyUnrealBridgeSignedRequest(value, keys.publicKeyPem, async () => false, now))
      .resolves.toMatchObject({ ok: false, reason: "replayed_request" });
    await expect(verifyUnrealBridgeSignedRequest(value, keys.publicKeyPem, async () => { throw new Error("database unavailable"); }, now))
      .resolves.toMatchObject({ ok: false, reason: "replay_store_unavailable" });
  });

  it("rejects unsupported nested commands", async () => {
    const keys = createUnrealBridgeDeviceKeyPair();
    const value = signUnrealBridgeRequest(projectRequest(), keys.privateKeyPem);
    const tampered = { ...value, request: { ...value.request, command: "run-shell", commandText: "id" } };
    await expect(verifyUnrealBridgeSignedRequest(tampered, keys.publicKeyPem, async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });
  });
});
