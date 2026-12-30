import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AXIOM_RUNTIME_REQUEST_MAX_BODY_BYTES,
  signAxiomRuntimeRequest,
  verifyAxiomRuntimeRequest,
  type AxiomRuntimeRequestToSign,
} from "./runtime-auth.js";

const pair = generateKeyPairSync("ed25519");
const otherPair = generateKeyPairSync("ed25519");
const now = 1_800_000_000_000;
const body = Buffer.from(JSON.stringify({ intent: "request-self-assessment" }), "utf8");

function request(overrides: Partial<AxiomRuntimeRequestToSign> = {}): AxiomRuntimeRequestToSign {
  return {
    runtimeId: "4a9b8d2e-2c47-4f45-9b0c-0a0e2b6a44d1",
    keyId: "axiom-key-01",
    requestId: "9f3c4d6a-3c29-4e58-8c8d-9b5b1d7d4f10",
    timestamp: now,
    nonce: "A".repeat(32),
    method: "POST",
    path: "/api/axiom/v1/send",
    body,
    ...overrides,
  };
}

describe("Axiom runtime request authentication", () => {
  it("signs and verifies a request bound to runtime, key, request, nonce, route and body", () => {
    const input = request();
    const signed = signAxiomRuntimeRequest(input, pair.privateKey);
    expect(signed.bodySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(signed.signature).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(verifyAxiomRuntimeRequest({ ...signed, body: input.body }, { publicKey: pair.publicKey, now })).toBe(true);
  });

  it("rejects a changed body", () => {
    const input = request();
    const signed = signAxiomRuntimeRequest(input, pair.privateKey);
    expect(verifyAxiomRuntimeRequest({
      ...signed,
      body: Buffer.from("altered payload"),
    }, { publicKey: pair.publicKey, now })).toBe(false);
  });

  it.each([
    { runtimeId: "4a9b8d2e-2c47-4f45-9b0c-0a0e2b6a44d2" },
    { keyId: "axiom-key-02" },
    { requestId: "9f3c4d6a-3c29-4e58-8c8d-9b5b1d7d4f11" },
    { nonce: "B".repeat(32) },
    { timestamp: now + 1 },
    { path: "/api/axiom/v1/poll" },
  ])("rejects a signed identity or route field changed after signing: %s", (override) => {
    const input = request();
    const signed = signAxiomRuntimeRequest(input, pair.privateKey);
    expect(verifyAxiomRuntimeRequest({
      ...signed,
      ...override,
      body: input.body,
    }, { publicKey: pair.publicKey, now })).toBe(false);
  });

  it("signs and verifies the dedicated lease-renewal route", () => {
    const input = request({ path: "/api/axiom/v1/renew" });
    const signed = signAxiomRuntimeRequest(input, pair.privateKey);
    expect(verifyAxiomRuntimeRequest({
      ...signed,
      body: input.body,
    }, { publicKey: pair.publicKey, now })).toBe(true);
  });

  it("rejects a request signed by another Ed25519 key", () => {
    const input = request();
    const signed = signAxiomRuntimeRequest(input, pair.privateKey);
    expect(verifyAxiomRuntimeRequest({
      ...signed,
      body: input.body,
    }, { publicKey: otherPair.publicKey, now })).toBe(false);
  });

  it("rejects stale requests and invalid clock-skew configuration", () => {
    const input = request();
    const signed = signAxiomRuntimeRequest(input, pair.privateKey);
    expect(verifyAxiomRuntimeRequest({
      ...signed,
      body: input.body,
    }, { publicKey: pair.publicKey, now: now + 3 * 60 * 1000 })).toBe(false);
    expect(verifyAxiomRuntimeRequest({
      ...signed,
      body: input.body,
    }, { publicKey: pair.publicKey, now, maxClockSkewMs: 500 })).toBe(false);
  });

  it.each([
    "/api/axiom/v1/../admin",
    "/api/axiom/v1/send?workspace=other",
    "/api/axiom/v1//send",
    "/api/axiom/v1/send%2fadmin",
    "/api/other/v1/send",
  ])("refuses non-canonical or out-of-scope route %s", (path) => {
    expect(() => signAxiomRuntimeRequest(request({ path }), pair.privateKey))
      .toThrow(/path is invalid/);
  });

  it("rejects malformed signatures and refuses oversized bodies", () => {
    const input = request();
    const signed = signAxiomRuntimeRequest(input, pair.privateKey);
    expect(verifyAxiomRuntimeRequest({
      ...signed,
      signature: "invalid",
      body: input.body,
    }, { publicKey: pair.publicKey, now })).toBe(false);
    expect(() => signAxiomRuntimeRequest(
      request({ body: Buffer.alloc(AXIOM_RUNTIME_REQUEST_MAX_BODY_BYTES + 1) }),
      pair.privateKey,
    )).toThrow(/byte limit/);
  });

  it("rejects unsupported methods", () => {
    expect(() => signAxiomRuntimeRequest(
      request({ method: "GET" as "POST" }),
      pair.privateKey,
    )).toThrow(/method is not supported/);
  });
});
