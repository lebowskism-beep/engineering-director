import { describe, expect, it } from "vitest";
import { createPrivateKey, sign } from "node:crypto";
import { createUnrealBridgeDeviceKeyPair } from "./bridge-auth.js";
import {
  createUnrealBridgePairingChallenge,
  createUnrealBridgePairingSigningPayload,
  verifyUnrealBridgePairingProof,
} from "./bridge-pairing.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const userSubject = "pairing-owner";
const deviceId = "20000000-0000-4000-8000-000000000002";

function signedProof() {
  const challenge = createUnrealBridgePairingChallenge(1_800_000_000_000);
  const keys = createUnrealBridgeDeviceKeyPair();
  const unsigned = {
    pairingId: challenge.pairingId,
    challenge: challenge.challenge,
    deviceId,
    publicKeyPem: keys.publicKeyPem,
  };
  const payload = createUnrealBridgePairingSigningPayload(unsigned, tenantId, userSubject);
  const privateKey = createPrivateKey(keys.privateKeyPem);
  return {
    proof: { ...unsigned, signature: sign(null, Buffer.from(payload), privateKey).toString("base64url") },
    challenge,
    keys,
  };
}

describe("Unreal bridge pairing proof", () => {
  it("creates a short-lived high-entropy challenge", () => {
    const challenge = createUnrealBridgePairingChallenge(1_800_000_000_000);
    expect(challenge.pairingId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(challenge.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge.expiresAt).toBe(1_800_000_300_000);
  });

  it("verifies proof of possession and binds the signature to user, tenant, device, and key", () => {
    const { proof, challenge, keys } = signedProof();
    const result = verifyUnrealBridgePairingProof(proof, tenantId, userSubject);
    expect(result).toEqual({
      ok: true,
      pairingId: challenge.pairingId,
      deviceId,
      challengeHash: expect.any(String),
      publicKeyPem: keys.publicKeyPem,
    });
    expect(verifyUnrealBridgePairingProof(proof, tenantId, "another-user").ok).toBe(false);
    expect(verifyUnrealBridgePairingProof(proof, "30000000-0000-4000-8000-000000000003", userSubject).ok).toBe(false);
  });

  it("rejects tampered challenge, device, key, and signature", () => {
    const { proof } = signedProof();
    expect(verifyUnrealBridgePairingProof({ ...proof, challenge: "a".repeat(43) }, tenantId, userSubject).ok).toBe(false);
    expect(verifyUnrealBridgePairingProof({ ...proof, deviceId: "30000000-0000-4000-8000-000000000003" }, tenantId, userSubject).ok).toBe(false);
    expect(verifyUnrealBridgePairingProof({ ...proof, signature: "a".repeat(86) }, tenantId, userSubject).ok).toBe(false);
    expect(verifyUnrealBridgePairingProof({ ...proof, publicKeyPem: "not a key" }, tenantId, userSubject).ok).toBe(false);
  });

  it("rejects unknown fields and invalid actor identities", () => {
    const { proof } = signedProof();
    expect(verifyUnrealBridgePairingProof({ ...proof, extra: true }, tenantId, userSubject).ok).toBe(false);
    expect(verifyUnrealBridgePairingProof(proof, tenantId, "bad\u0000subject").ok).toBe(false);
  });
});
