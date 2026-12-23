import { describe, expect, it } from "vitest";
import { createUnrealBridgeDeviceKeyPair } from "./bridge-auth.js";
import {
  createUnrealBridgePairingMaterial,
  hashUnrealBridgePairingSecret,
  isValidUnrealBridgeDeviceName,
  matchesUnrealBridgePairingSecret,
  normalizeUnrealBridgePublicKeyPem,
  signUnrealBridgePairingProof,
  verifyUnrealBridgePairingProof,
} from "./bridge-pairing.js";

describe("Unreal bridge pairing primitives", () => {
  it("creates a short-lived, high-entropy, one-time pairing material", () => {
    const material = createUnrealBridgePairingMaterial(1_800_000_000_000);
    expect(material.sessionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(material.pairingSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(material.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(material.secretHash).toHaveLength(32);
    expect(material.challengeBytes).toHaveLength(32);
    expect(material.expiresAt).toBe(1_800_000_300_000);
    expect(material.pairingSecret).not.toBe(material.challenge);
  });

  it("hashes only canonical 32-byte base64url pairing secrets", () => {
    const material = createUnrealBridgePairingMaterial();
    expect(hashUnrealBridgePairingSecret(material.pairingSecret)).toEqual(material.secretHash);
    expect(hashUnrealBridgePairingSecret("not-a-secret")).toBeNull();
    expect(hashUnrealBridgePairingSecret(material.pairingSecret + "=")).toBeNull();
    expect(matchesUnrealBridgePairingSecret(material.pairingSecret, material.secretHash)).toBe(true);
    expect(matchesUnrealBridgePairingSecret("A".repeat(43), material.secretHash)).toBe(false);
    expect(matchesUnrealBridgePairingSecret(material.pairingSecret, "not a buffer")).toBe(false);
  });

  it("canonicalizes only Ed25519 public keys", () => {
    const pair = createUnrealBridgeDeviceKeyPair();
    expect(normalizeUnrealBridgePublicKeyPem(pair.publicKeyPem)).toBe(pair.publicKeyPem);
    expect(normalizeUnrealBridgePublicKeyPem("not a public key")).toBeNull();
    expect(normalizeUnrealBridgePublicKeyPem(42)).toBeNull();
  });

  it("verifies a proof of possession for the exact session and challenge", () => {
    const pair = createUnrealBridgeDeviceKeyPair();
    const material = createUnrealBridgePairingMaterial();
    const proof = signUnrealBridgePairingProof(
      material.sessionId,
      material.challenge,
      pair.privateKeyPem,
    );
    expect(verifyUnrealBridgePairingProof(
      material.sessionId, material.challenge, proof, pair.publicKeyPem,
    )).toBe(true);
    expect(verifyUnrealBridgePairingProof(
      material.sessionId, material.challenge, (proof[0] === "A" ? "B" : "A") + proof.slice(1), pair.publicKeyPem,
    )).toBe(false);
    expect(verifyUnrealBridgePairingProof(
      material.sessionId, material.challenge, proof, createUnrealBridgeDeviceKeyPair().publicKeyPem,
    )).toBe(false);
    expect(verifyUnrealBridgePairingProof(
      "00000000-0000-4000-8000-000000000000", material.challenge, proof, pair.publicKeyPem,
    )).toBe(false);
    expect(verifyUnrealBridgePairingProof(
      material.sessionId, "bad-challenge", proof, pair.publicKeyPem,
    )).toBe(false);
  });

  it("rejects invalid time values and device labels", () => {
    expect(() => createUnrealBridgePairingMaterial(Number.NaN)).toThrow();
    expect(isValidUnrealBridgeDeviceName("Desktop companion")).toBe(true);
    expect(isValidUnrealBridgeDeviceName("")).toBe(false);
    expect(isValidUnrealBridgeDeviceName(" padded ")).toBe(false);
    expect(isValidUnrealBridgeDeviceName("bad" + String.fromCharCode(10) + "name")).toBe(false);
    expect(isValidUnrealBridgeDeviceName("x".repeat(81))).toBe(false);
  });
});
