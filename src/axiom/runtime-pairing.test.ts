import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AXIOM_PAIRING_MAX_TTL_MS,
  axiomRuntimePublicKeyFingerprint,
  signAxiomRuntimePairingChallenge,
  verifyAxiomRuntimePairingProof,
  type AxiomRuntimePairingChallenge,
} from "./runtime-pairing.js";

const pair = generateKeyPairSync("ed25519");
const otherPair = generateKeyPairSync("ed25519");
const now = 1_800_000_000_000;

function challenge(overrides: Partial<AxiomRuntimePairingChallenge> = {}): AxiomRuntimePairingChallenge {
  return {
    challengeId: "4a9b8d2e-2c47-4f45-9b0c-0a0e2b6a44d1",
    runtimeId: "9f3c4d6a-3c29-4e58-8c8d-9b5b1d7d4f10",
    tenantId: "d7b9e0e1-6d4f-4d4a-9f0a-8c6b5a4e3d2c",
    workspaceId: "e7b9e0e1-6d4f-4d4a-9f0a-8c6b5a4e3d2d",
    approvedBySubject: "human-subject-123",
    keyId: "axiom-key-01",
    challenge: "A".repeat(43),
    expiresAt: now + AXIOM_PAIRING_MAX_TTL_MS,
    ...overrides,
  };
}

describe("Axiom runtime pairing proof", () => {
  it("signs and verifies the exact operator-issued runtime/workspace challenge", () => {
    const input = challenge();
    const signature = signAxiomRuntimePairingChallenge(input, pair.privateKey);
    expect(signature).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(verifyAxiomRuntimePairingProof(input, signature, pair.publicKey, now)).toBe(true);
  });

  it.each([
    { challengeId: "4a9b8d2e-2c47-4f45-9b0c-0a0e2b6a44d2" },
    { runtimeId: "9f3c4d6a-3c29-4e58-8c8d-9b5b1d7d4f11" },
    { tenantId: "d7b9e0e1-6d4f-4d4a-9f0a-8c6b5a4e3d2d" },
    { workspaceId: "e7b9e0e1-6d4f-4d4a-9f0a-8c6b5a4e3d2e" },
    { approvedBySubject: "another-human" },
    { keyId: "axiom-key-02" },
    { challenge: "B".repeat(43) },
    { expiresAt: now + 1 },
  ])("rejects a challenge whose bound field changed: %s", (override) => {
    const original = challenge();
    const signature = signAxiomRuntimePairingChallenge(original, pair.privateKey);
    expect(verifyAxiomRuntimePairingProof(
      { ...original, ...override },
      signature,
      pair.publicKey,
      now,
    )).toBe(false);
  });

  it("rejects a proof from a different public key", () => {
    const input = challenge();
    const signature = signAxiomRuntimePairingChallenge(input, pair.privateKey);
    expect(verifyAxiomRuntimePairingProof(input, signature, otherPair.publicKey, now)).toBe(false);
  });

  it("rejects expired, overlong, malformed and invalid-time challenges", () => {
    const input = challenge();
    const signature = signAxiomRuntimePairingChallenge(input, pair.privateKey);
    expect(verifyAxiomRuntimePairingProof(input, signature, pair.publicKey, input.expiresAt)).toBe(false);
    expect(verifyAxiomRuntimePairingProof(
      { ...input, expiresAt: now + AXIOM_PAIRING_MAX_TTL_MS + 1 },
      signature,
      pair.publicKey,
      now,
    )).toBe(false);
    expect(verifyAxiomRuntimePairingProof(input, "invalid", pair.publicKey, now)).toBe(false);
    expect(verifyAxiomRuntimePairingProof(input, signature, pair.publicKey, Number.NaN)).toBe(false);
  });

  it("rejects malformed challenge identity and control characters", () => {
    const input = challenge({ approvedBySubject: "subject\\nforged" });
    expect(() => signAxiomRuntimePairingChallenge(input, pair.privateKey))
      .toThrow(/challenge is invalid/);
  });

  it("fingerprints only bounded PEM public-key encodings", () => {
    const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(axiomRuntimePublicKeyFingerprint(pem)).toMatch(/^[0-9a-f]{64}$/);
    expect(() => axiomRuntimePublicKeyFingerprint("not-a-public-key")).toThrow(/public key is invalid/);
  });
});
