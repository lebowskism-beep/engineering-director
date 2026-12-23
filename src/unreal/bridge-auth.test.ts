import { describe, expect, it, vi } from "vitest";
import {
  createUnrealBridgeDeviceSecret,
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

function signed(request: UnrealBridgeV2Request, secret = createUnrealBridgeDeviceSecret()) {
  return { secret, value: signUnrealBridgeRequest(request, secret) };
}

describe("authenticated Unreal bridge v2 requests", () => {
  it("creates 256-bit device secrets", () => {
    expect(createUnrealBridgeDeviceSecret()).toHaveLength(32);
  });

  it("authenticates a signed registered-project request and consumes its nonce", async () => {
    const request = projectRequest();
    const { secret, value } = signed(request);
    const consumeNonce = vi.fn(async () => true);
    await expect(verifyUnrealBridgeSignedRequest(value, secret, consumeNonce, now)).resolves.toEqual({
      ok: true, request,
    });
    expect(consumeNonce).toHaveBeenCalledWith({
      deviceId, nonce: request.nonce, expiresAt: request.expiresAt,
    });
  });

  it("authenticates a capabilities request without a project grant", async () => {
    const request = capabilitiesRequest();
    const { secret, value } = signed(request);
    await expect(verifyUnrealBridgeSignedRequest(value, secret, async () => true, now))
      .resolves.toEqual({ ok: true, request });
  });

  it("rejects a modified request and does not consume its nonce", async () => {
    const { secret, value } = signed(projectRequest());
    const consumeNonce = vi.fn(async () => true);
    const tampered = {
      ...value,
      request: { ...value.request, projectId: "e31f6a70-0d84-4e36-9a62-7b8c0d1e2f30" },
    };
    await expect(verifyUnrealBridgeSignedRequest(tampered, secret, consumeNonce, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_signature" });
    expect(consumeNonce).not.toHaveBeenCalled();
  });

  it("rejects incorrect secrets and malformed envelopes", async () => {
    const { value } = signed(projectRequest());
    await expect(verifyUnrealBridgeSignedRequest(value, createUnrealBridgeDeviceSecret(), async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_signature" });
    await expect(verifyUnrealBridgeSignedRequest({ ...value, extra: true }, Buffer.alloc(32), async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });
    await expect(verifyUnrealBridgeSignedRequest(value, Buffer.alloc(31), async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_secret" });
  });

  it("rejects expired, future-dated, and excessively long-lived requests before nonce storage", async () => {
    const secret = createUnrealBridgeDeviceSecret();
    const consumeNonce = vi.fn(async () => true);
    const expired = projectRequest({ expiresAt: now });
    await expect(verifyUnrealBridgeSignedRequest(signUnrealBridgeRequest(expired, secret), secret, consumeNonce, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });

    const future = projectRequest({ issuedAt: now + 60_000, expiresAt: now + 90_000 });
    await expect(verifyUnrealBridgeSignedRequest(signUnrealBridgeRequest(future, secret), secret, consumeNonce, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });

    const longLived = projectRequest({ expiresAt: now + 6 * 60_000 });
    await expect(verifyUnrealBridgeSignedRequest(signUnrealBridgeRequest(longLived, secret), secret, consumeNonce, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });
    expect(consumeNonce).not.toHaveBeenCalled();
  });

  it("rejects replayed nonces and fails closed when durable replay storage is unavailable", async () => {
    const { secret, value } = signed(projectRequest());
    await expect(verifyUnrealBridgeSignedRequest(value, secret, async () => false, now))
      .resolves.toMatchObject({ ok: false, reason: "replayed_request" });
    await expect(verifyUnrealBridgeSignedRequest(value, secret, async () => { throw new Error("database unavailable"); }, now))
      .resolves.toMatchObject({ ok: false, reason: "replay_store_unavailable" });
  });

  it("rejects unsupported nested commands", async () => {
    const { secret, value } = signed(projectRequest());
    const tampered = { ...value, request: { ...value.request, command: "run-shell", commandText: "id" } };
    await expect(verifyUnrealBridgeSignedRequest(tampered, secret, async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });
  });
});
