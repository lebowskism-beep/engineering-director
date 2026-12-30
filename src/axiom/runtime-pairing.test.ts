import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  axiomRuntimePublicKeyFingerprint,
  signAxiomRuntimePairingChallenge,
  verifyAxiomRuntimePairingProof,
  type AxiomRuntimePairingChallenge,
} from "./runtime-pairing.js";

const now = 1_800_000_000_000;
const challenge: AxiomRuntimePairingChallenge = {
  challengeId: "40000000-0000-4000-8000-000000000004",
  runtimeId: "50000000-0000-4000-8000-000000000005",
  tenantId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000002",
  approvedBySubject: "workspace-owner-subject",
  keyId: "axiom-key-01",
  challenge: Buffer.alloc(32, 7).toString("base64url"),
  expiresAt: now + 120_000,
};
const pair = generateKeyPairSync("ed25519");
const otherPair = generateKeyPairSync("ed25519");

describe("Axiom runtime pairing proof", () => {
  it("proves possession for the exact runtime, operator, tenant and workspace", () => {
    const signature = signAxiomRuntimePairingChallenge(challenge, pair.privateKey);
    expect(verifyAxiomRuntimePairingProof(challenge, signature, pair.publicKey, now)).toBe(true);
  });

  it("rejects proof signed by another private key", () => {
    const signature = signAxiomRuntimePairingChallenge(challenge, otherPair.privateKey);
    expect(verifyAxiomRuntimePairingProof(challenge, signature, pair.publicKey, now)).toBe(false);
  });

  it.each([
    { runtimeId: "50000000-0000-4000-8000-000000000006" },
    { tenantId: "10000000-0000-4000-8000-000000000009" },
    { workspaceId: "20000000-0000-4000-8000-000000000009" },
    { approvedBySubject: "different-owner" },
    { keyId: "axiom-key-02" },
  ])("rejects challenge substitution: %s", (override) => {
    const signature = signAxiomRuntimePairingChallenge(challenge, pair.privateKey);
    expect(verifyAxiomRuntimePairingProof(
      { ...challenge, ...override },
      signature,
      pair.publicKey,
      now,
    )).toBe(false);
  });

  it("rejects expired, overlong and malformed challenges", () => {
    const signature = signAxiomRuntimePairingChallenge(challenge, pair.privateKey);
    expect(verifyAxiomRuntimePairingProof(challenge, signature, pair.publicKey, challenge.expiresAt)).toBe(false);
    expect(verifyAxiomRuntimePairingProof(
      { ...challenge, expiresAt: now + 6 * 60 * 1000 },
      signature,
      pair.publicKey,
      now,
    )).toBe(false);
    expect(verifyAxiomRuntimePairingProof(challenge, "invalid", pair.publicKey, now)).toBe(false);
  });

  it("rejects a challenge signed under another protocol's domain", () => {
    const signature = signAxiomRuntimePairingChallenge(challenge, pair.privateKey);
    expect(verifyAxiomRuntimePairingProof(
      { ...challenge, challengeId: "40000000-0000-4000-8000-000000000099" },
      signature,
      pair.publicKey,
      now,
    )).toBe(false);
  });

  it("returns a stable SHA-256 public-key fingerprint", () => {
    const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(axiomRuntimePublicKeyFingerprint(pem)).toMatch(/^[0-9a-f]{64}$/);
    expect(axiomRuntimePublicKeyFingerprint(pem)).toBe(axiomRuntimePublicKeyFingerprint(pem));
    expect(() => axiomRuntimePublicKeyFingerprint("not a key")).toThrow();\n    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });\n    const rsaPem = rsa.publicKey.export({ type: "spki", format: "pem" }).toString();\n    expect(() => axiomRuntimePublicKeyFingerprint(rsaPem)).toThrow();
  });
});
