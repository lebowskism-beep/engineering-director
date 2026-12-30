import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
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
const keyId = "axiom-poll-test-key";
const grantId = randomUUID();
const correlationId = randomUUID();
const responsePayload = {
  protocolVersion: 1,
  messageType: "self_assessment_response",
  correlationId,
  runtimeVersion: "nova-test",
  capabilities: [],
  blockers: [],
  requiredTools: [],
  requiredPermissions: [],
  safeActionsAvailableNow: ["Continue bounded engineering work."],
  proposedNextSteps: [],
  confidence: "medium",
  confidenceEvidence: ["Synthetic route fixture."],
};
const payloadBytes = Buffer.from(JSON.stringify(responsePayload), "utf8");

function signedRequest(bodyValue: unknown): Request {
  const body = Buffer.from(JSON.stringify(bodyValue), "utf8");
  const signed = signAxiomRuntimeRequest({
    runtimeId, keyId, requestId: randomUUID(), timestamp: Date.now(),
    nonce: randomBytes(32).toString("base64url"), method: "POST",
    path: "/api/axiom/v1/poll", body,
  }, privateKey);
  return new Request("https://engineering-director.test/api/axiom/v1/poll", {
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

describe("Axiom authenticated inbox poll endpoint", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("lookup_runtime_key")) {
        return { rows: [{ runtimeStatus: "active", keyStatus: "active", publicKeyPem }] };
      }
      return { rows: [{
        deliveryId: randomUUID(), messageId: randomUUID(), leaseToken: "a".repeat(72),
        fencingGeneration: "2", grantId, correlationId, payloadBytes,
        payloadSha256: createHash("sha256").update(payloadBytes).digest("hex"),
        messageExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      }] };
    });
  });

  it("authenticates the runtime and returns one digest-verified correlated delivery", async () => {
    const response = await POST(signedRequest({
      grantId, protocolVersion: 1, messageType: "poll_request", leaseSeconds: 60,
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      accepted: true,
      delivery: { grantId, correlationId, fencingGeneration: 2, leaseExpiresAt: expect.any(String), response: responsePayload },
    });
    expect(String(mockQuery.mock.calls[1]?.[0])).toContain("claim_next_for_axiom");
  });

  it("returns an empty inbox without inventing a delivery", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ runtimeStatus: "active", keyStatus: "active", publicKeyPem }] })
      .mockResolvedValueOnce({ rows: [] });
    const response = await POST(signedRequest({
      grantId, protocolVersion: 1, messageType: "poll_request", leaseSeconds: 60,
    }));
    await expect(response.json()).resolves.toEqual({ accepted: true, delivery: null });
  });

  it("rejects a database payload whose digest does not match its bytes", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ runtimeStatus: "active", keyStatus: "active", publicKeyPem }] })
      .mockResolvedValueOnce({ rows: [{
        deliveryId: randomUUID(), messageId: randomUUID(), leaseToken: "a".repeat(72),
        fencingGeneration: "1", grantId, correlationId, payloadBytes, payloadSha256: "0".repeat(64),
        messageExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      }] });
    const response = await POST(signedRequest({
      grantId, protocolVersion: 1, messageType: "poll_request", leaseSeconds: 60,
    }));
    expect(response.status).toBe(503);
  });

  it("rejects a poll request with an unsupported lease duration before database access", async () => {
    const response = await POST(signedRequest({
      grantId, protocolVersion: 1, messageType: "poll_request", leaseSeconds: 301,
    }));
    expect(response.status).toBe(400);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("lookup_runtime_key");
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("claim_next_for_axiom"))).toBe(false);
  });
});
