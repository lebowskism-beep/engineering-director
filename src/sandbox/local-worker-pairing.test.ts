import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  localWorkerPublicKeyFingerprint,
  signLocalWorkerPairingChallenge,
  verifyLocalWorkerPairingProof,
  type LocalWorkerPairingChallenge,
} from "./local-worker-pairing.js";

const now = 1_800_000_000_000;
const challenge: LocalWorkerPairingChallenge = {
  challengeId: "40000000-0000-4000-8000-000000000004",
  tenantId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000002",
  actorSubject: "workspace-owner-subject",
  keyId: "worker-key-01",
  challenge: Buffer.alloc(32, 7).toString("base64url"),
  expiresAt: now + 120_000,
};
const pair = generateKeyPairSync("ed25519");
const otherPair = generateKeyPairSync("ed25519");

describe("local worker pairing proof", () => {
  it("proves possession of the private key for the exact actor and workspace challenge", () => {
    const signature = signLocalWorkerPairingChallenge(challenge, pair.privateKey);
    expect(verifyLocalWorkerPairingProof(challenge, signature, pair.publicKey, now)).toBe(true);
  });

  it("rejects proof signed by a different private key", () => {
    const signature = signLocalWorkerPairingChallenge(challenge, otherPair.privateKey);
    expect(verifyLocalWorkerPairingProof(challenge, signature, pair.publicKey, now)).toBe(false);
  });

  it("rejects a challenge replayed after expiry", () => {
    const signature = signLocalWorkerPairingChallenge(challenge, pair.privateKey);
    expect(verifyLocalWorkerPairingProof(challenge, signature, pair.publicKey, challenge.expiresAt)).toBe(false);
  });

  it("rejects challenge-field substitution", () => {
    const signature = signLocalWorkerPairingChallenge(challenge, pair.privateKey);
    expect(verifyLocalWorkerPairingProof(
      { ...challenge, workspaceId: "20000000-0000-4000-8000-000000000099" },
      signature,
      pair.publicKey,
      now,
    )).toBe(false);
  });

  it("rejects malformed signatures and challenges outside the bounded lifetime", () => {
    expect(verifyLocalWorkerPairingProof(challenge, "invalid", pair.publicKey, now)).toBe(false);
    expect(verifyLocalWorkerPairingProof(
      { ...challenge, expiresAt: now + 10 * 60 * 1000 },
      signLocalWorkerPairingChallenge(challenge, pair.privateKey),
      pair.publicKey,
      now,
    )).toBe(false);
  });

  it("produces a stable SHA-256 fingerprint for a public key", () => {
    const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(localWorkerPublicKeyFingerprint(pem)).toMatch(/^[0-9a-f]{64}$/);
    expect(localWorkerPublicKeyFingerprint(pem)).toBe(localWorkerPublicKeyFingerprint(pem));
  });
});
