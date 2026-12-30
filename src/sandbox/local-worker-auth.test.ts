import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  signWorkerRequest,
  verifyWorkerRequest,
  type WorkerRequestToSign,
} from "./local-worker-auth.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const now = 1_800_000_000_000;
const body = Buffer.from(JSON.stringify({ capability: "node_builtin_tests" }), "utf8");

function request(overrides: Partial<WorkerRequestToSign> = {}): WorkerRequestToSign {
  return {
    workerId: "4a9b8d2e-2c47-4f45-9b0c-0a0e2b6a44d1",
    keyId: "worker-key-01",
    requestId: "9f3c4d6a-3c29-4e58-8c8d-9b5b1d7d4f10",
    timestamp: now,
    nonce: "A".repeat(22),
    method: "POST",
    path: "/api/worker/v1/poll",
    body,
    ...overrides,
  };
}

describe("paired local worker request authentication", () => {
  it("signs and verifies an Ed25519 request bound to its body and route", () => {
    const input = request();
    const signed = signWorkerRequest(input, privateKey);
    expect(signed.bodySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(signed.signature).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(verifyWorkerRequest({ ...signed, body: input.body }, { publicKey, now })).toBe(true);
  });

  it("rejects a body changed after signing", () => {
    const input = request();
    const signed = signWorkerRequest(input, privateKey);
    expect(verifyWorkerRequest({
      ...signed,
      body: Buffer.from("different body"),
    }, { publicKey, now })).toBe(false);
  });

  it("rejects a route changed after signing", () => {
    const input = request();
    const signed = signWorkerRequest(input, privateKey);
    expect(verifyWorkerRequest({
      ...signed,
      path: "/api/worker/v1/results",
      body: input.body,
    }, { publicKey, now })).toBe(false);
  });

  it("rejects requests outside the allowed clock-skew window", () => {
    const input = request();
    const signed = signWorkerRequest(input, privateKey);
    expect(verifyWorkerRequest({
      ...signed,
      body: input.body,
    }, { publicKey, now: now + 3 * 60 * 1000 })).toBe(false);
  });

  it("rejects a request signed by a different worker key", () => {
    const input = request();
    const signed = signWorkerRequest(input, privateKey);
    const other = generateKeyPairSync("ed25519");
    expect(verifyWorkerRequest({
      ...signed,
      body: input.body,
    }, { publicKey: other.publicKey, now })).toBe(false);
  });

  it.each([
    { path: "/api/worker/v1/../admin" },
    { path: "/api/worker/v1/poll?tenant=other" },
    { path: "/api/worker/v1//poll" },
    { path: "/api/worker/v1/poll%2fadmin" },
    { path: "/api/other/v1/poll" },
  ])("refuses non-canonical or out-of-scope routes: %s", (override) => {
    expect(() => signWorkerRequest(request(override), privateKey)).toThrow(/path is invalid/);
  });

  it("refuses unsupported methods and malformed request identities", () => {
    expect(() => signWorkerRequest(request({ method: "PUT" as "GET" }), privateKey))
      .toThrow(/method is not supported/);
    expect(() => signWorkerRequest(request({ nonce: "short" }), privateKey))
      .toThrow(/nonce is invalid/);
  });

  it("rejects malformed signatures and altered body digests", () => {
    const input = request();
    const signed = signWorkerRequest(input, privateKey);
    expect(verifyWorkerRequest({
      ...signed,
      signature: "not-a-signature",
      body: input.body,
    }, { publicKey, now })).toBe(false);
    expect(verifyWorkerRequest({
      ...signed,
      bodySha256: "0".repeat(64),
      body: input.body,
    }, { publicKey, now })).toBe(false);
  });
});
