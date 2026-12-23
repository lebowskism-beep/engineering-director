import { describe, expect, it, vi } from "vitest";
import {
  createUnrealBridgeDeviceSecret,
  signUnrealBridgeEnvelope,
  verifyUnrealBridgeEnvelope,
} from "./bridge-auth.js";

const deviceId = "2f8a7c30-3f12-4a8e-9b21-8e5a6c2d14f0";
const projectId = "c21f6a70-0d84-4e36-9a62-7b8c0d1e2f30";
const request = {
  protocolVersion: 1 as const,
  requestId: "a31e6c90-4d21-4b76-8c2a-9f10d3e5b7c8",
  command: "capabilities" as const,
};
const now = 1_800_000_000_000;

function envelope(secret = createUnrealBridgeDeviceSecret()) {
  const unsigned = {
    protocolVersion: 1 as const,
    deviceId,
    projectId,
    issuedAt: now,
    expiresAt: now + 30_000,
    nonce: "abcdefghijklmnopqrstuv",
    request,
  };
  return { secret, signed: signUnrealBridgeEnvelope(unsigned, secret) };
}

describe("authenticated Unreal bridge envelopes", () => {
  it("creates 256-bit device secrets", () => {
    expect(createUnrealBridgeDeviceSecret()).toHaveLength(32);
  });

  it("authenticates a signed request and consumes its nonce", async () => {
    const { secret, signed } = envelope();
    const consumeNonce = vi.fn(async () => true);
    await expect(verifyUnrealBridgeEnvelope(signed, secret, consumeNonce, now)).resolves.toEqual({
      ok: true, deviceId, projectId, request,
    });
    expect(consumeNonce).toHaveBeenCalledWith({ deviceId, nonce: signed.nonce, expiresAt: now + 30_000 });
  });

  it("rejects a modified request and does not consume its nonce", async () => {
    const { secret, signed } = envelope();
    const consumeNonce = vi.fn(async () => true);
    const tampered = { ...signed, request: { ...request, command: "discover-project", projectPath: "Game/Game.uproject" } };
    await expect(verifyUnrealBridgeEnvelope(tampered, secret, consumeNonce, now)).resolves.toMatchObject({
      ok: false, reason: "invalid_signature",
    });
    expect(consumeNonce).not.toHaveBeenCalled();
  });

  it("rejects an incorrect secret and malformed envelope", async () => {
    const { signed } = envelope();
    await expect(verifyUnrealBridgeEnvelope(signed, createUnrealBridgeDeviceSecret(), async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_signature" });
    await expect(verifyUnrealBridgeEnvelope({ ...signed, extra: true }, Buffer.alloc(32), async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });
    await expect(verifyUnrealBridgeEnvelope(signed, Buffer.alloc(31), async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_secret" });
  });

  it("rejects expired, future-dated, and excessively long-lived requests", async () => {
    const { secret, signed } = envelope();
    const consumeNonce = vi.fn(async () => true);
    await expect(verifyUnrealBridgeEnvelope({ ...signed, expiresAt: now }, secret, consumeNonce, now))
      .resolves.toMatchObject({ ok: false, reason: "request_expired" });
    const future = signUnrealBridgeEnvelope({ ...signed, issuedAt: now + 60_000, expiresAt: now + 90_000, signature: undefined } as never, secret);
    await expect(verifyUnrealBridgeEnvelope(future, secret, consumeNonce, now))
      .resolves.toMatchObject({ ok: false, reason: "request_too_far_in_future" });
    const longLived = signUnrealBridgeEnvelope({ ...signed, expiresAt: now + 120_000, signature: undefined } as never, secret);
    await expect(verifyUnrealBridgeEnvelope(longLived, secret, consumeNonce, now))
      .resolves.toMatchObject({ ok: false, reason: "request_ttl_exceeded" });
    expect(consumeNonce).not.toHaveBeenCalled();
  });

  it("rejects replayed nonces and fails closed when replay storage is unavailable", async () => {
    const { secret, signed } = envelope();
    await expect(verifyUnrealBridgeEnvelope(signed, secret, async () => false, now))
      .resolves.toMatchObject({ ok: false, reason: "replayed_request" });
    await expect(verifyUnrealBridgeEnvelope(signed, secret, async () => { throw new Error("db down"); }, now))
      .resolves.toMatchObject({ ok: false, reason: "replay_store_unavailable" });
  });

  it("rejects requests containing unsupported nested bridge commands", async () => {
    const { secret, signed } = envelope();
    const badRequest = { ...signed, request: { ...request, command: "run-shell", commandText: "id" } };
    await expect(verifyUnrealBridgeEnvelope(badRequest, secret, async () => true, now))
      .resolves.toMatchObject({ ok: false, reason: "invalid_envelope" });
  });
});
