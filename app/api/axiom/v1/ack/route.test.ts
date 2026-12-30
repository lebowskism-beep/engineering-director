import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAxiomRuntimeRequest } from "../../../../../src/axiom/runtime-auth.js";

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }));
vi.mock("../../../../../src/db/transaction.js", () => ({
  withAxiomDatabaseTransaction: vi.fn(async (work: (client: { query: typeof mockQuery }) => Promise<unknown>) =>
    work({ query: mockQuery })),
}));

import { POST } from "./route.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const runtimeId = randomUUID();
const keyId = "axiom-ack-test-key";
const grantId = randomUUID();
const deliveryId = randomUUID();

function signedRequest(bodyValue: unknown): Request {
  const body = Buffer.from(JSON.stringify(bodyValue), "utf8");
  const signed = signAxiomRuntimeRequest({
    runtimeId, keyId, requestId: randomUUID(), timestamp: Date.now(),
    nonce: randomBytes(32).toString("base64url"), method: "POST",
    path: "/api/axiom/v1/ack", body,
  }, privateKey);
  return new Request("https://engineering-director.test/api/axiom/v1/ack", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-axiom-runtime-id": signed.runtimeId,
      "x-axiom-key-id": signed.keyId,
      "x-axiom-request-id": signed.requestId,
      "x-axiom-timestamp": String(signed.timestamp),
      "x-axiom-nonce": signed.nonce,
      "x-axiom-body-sha256": signed.bodySha256,
      "x-axiom-signature": signed.signature,
    },
    body,
  });
}

describe("Axiom authenticated inbox acknowledgement endpoint", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("lookup_runtime_key")) {
        return { rows: [{ runtimeStatus: "active", keyStatus: "active", publicKeyPem }] };
      }
      return { rows: [{ messageId: randomUUID() }] };
    });
  });

  it("authenticates the runtime and acknowledges its exact fenced delivery", async () => {
    const leaseToken = randomBytes(36).toString("hex");
    const response = await POST(signedRequest({
      grantId, protocolVersion: 1, messageType: "ack_request",
      deliveryId, leaseToken, fencingGeneration: 3,
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ acknowledged: true });
    expect(String(mockQuery.mock.calls[1]?.[0])).toContain("acknowledge_for_axiom");
    expect(mockQuery.mock.calls[1]?.[1]?.[6]).toBe(deliveryId);
    expect(mockQuery.mock.calls[1]?.[1]?.[8]).toBe(3);
  });

  it("rejects malformed acknowledgement fences before database mutation", async () => {
    const response = await POST(signedRequest({
      grantId, protocolVersion: 1, messageType: "ack_request",
      deliveryId, leaseToken: "short", fencingGeneration: 0,
    }));
    expect(response.status).toBe(400);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("lookup_runtime_key");
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("acknowledge_for_axiom"))).toBe(false);
  });

  it("maps stale lease rejection to conflict", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ runtimeStatus: "active", keyStatus: "active", publicKeyPem }] })
      .mockRejectedValueOnce(Object.assign(new Error("lease lost"), { code: "55000" }));
    const response = await POST(signedRequest({
      grantId, protocolVersion: 1, messageType: "ack_request",
      deliveryId, leaseToken: randomBytes(36).toString("hex"), fencingGeneration: 3,
    }));
    expect(response.status).toBe(409);
  });
});
