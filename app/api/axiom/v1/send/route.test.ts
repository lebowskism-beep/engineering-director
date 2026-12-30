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
const keyId = "axiom-test-key";

function signedRequest(bodyValue: unknown, overrides: Record<string, string> = {}): Request {
  const body = Buffer.from(JSON.stringify(bodyValue), "utf8");
  const identity = {
    runtimeId,
    keyId,
    requestId: randomUUID(),
    timestamp: Date.now(),
    nonce: randomBytes(32).toString("base64url"),
    method: "POST" as const,
    path: "/api/axiom/v1/send",
    body,
  };
  const signed = signAxiomRuntimeRequest(identity, privateKey);
  const headers = new Headers({
    "content-type": "application/json",
    "x-axiom-runtime-id": signed.runtimeId,
    "x-axiom-key-id": signed.keyId,
    "x-axiom-request-id": signed.requestId,
    "x-axiom-timestamp": String(signed.timestamp),
    "x-axiom-nonce": signed.nonce,
    "x-axiom-body-sha256": signed.bodySha256,
    "x-axiom-signature": signed.signature,
    ...overrides,
  });
  return new Request("https://engineering-director.test/api/axiom/v1/send", {
    method: "POST",
    headers,
    body,
  });
}

const message = () => ({
  grantId: randomUUID(),
  protocolVersion: 1,
  messageType: "self_assessment_request",
  correlationId: randomUUID(),
  idempotencyKey: randomUUID(),
  prompt: "Report actual capabilities, evidence, blockers, and required permissions.",
  runtimeVersion: "0.1.0",
  reportedCapabilities: ["plan.decompose"],
  observedAt: Date.now(),
});

describe("Axiom authenticated send endpoint", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("lookup_runtime_key")) {
        return { rows: [{ runtimeStatus: "active", keyStatus: "active", publicKeyPem }] };
      }
      return { rows: [{ messageId: randomUUID(), created: true, replayed: false }] };
    });
  });

  it("verifies the Ed25519 request and calls the restricted atomic mailbox operation", async () => {
    const payload = message();
    const response = await POST(signedRequest(payload));
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      accepted: true,
      created: true,
      replayed: false,
    });
    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(String(mockQuery.mock.calls[1]?.[0])).toContain("axiom_private.send_to_nova");
    expect(mockQuery.mock.calls[1]?.[1]?.[5]).toBe(payload.grantId);
  });

  it("rejects a body digest mismatch before attempting mailbox mutation", async () => {
    const response = await POST(signedRequest(message(), {
      "x-axiom-body-sha256": "0".repeat(64),
    }));
    expect(response.status).toBe(401);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("lookup_runtime_key");
  });

  it("rejects an invalid Ed25519 signature before mailbox mutation", async () => {
    const request = signedRequest(message());
    const headers = new Headers(request.headers);
    headers.set("x-axiom-signature", "A".repeat(86));
    const response = await POST(new Request(request.url, {
      method: "POST",
      headers,
      body: await request.text(),
    }));
    expect(response.status).toBe(401);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("lookup_runtime_key");
  });

  it("rejects an expired signature timestamp", async () => {
    const payload = message();
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const identity = {
      runtimeId,
      keyId,
      requestId: randomUUID(),
      timestamp: Date.now() - 10 * 60 * 1000,
      nonce: randomBytes(32).toString("base64url"),
      method: "POST" as const,
      path: "/api/axiom/v1/send",
      body,
    };
    const signed = signAxiomRuntimeRequest(identity, privateKey);
    const response = await POST(new Request("https://engineering-director.test/api/axiom/v1/send", {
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
    }));
    expect(response.status).toBe(401);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("lookup_runtime_key");
  });

  it("rejects inactive runtime keys and does not invoke send", async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ runtimeStatus: "active", keyStatus: "revoked", publicKeyPem }],
    });
    const response = await POST(signedRequest(message()));
    expect(response.status).toBe(401);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid UTF-8 before database access", async () => {
    const response = await POST(new Request("https://engineering-director.test/api/axiom/v1/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: new Uint8Array([0xff, 0xfe]),
    }));
    expect(response.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects duplicate JSON object keys before database access", async () => {
    const body = Buffer.from(
      '{"grantId":"30000000-0000-4000-8000-000000000003","grantId":"30000000-0000-4000-8000-000000000004"}',
      "utf8",
    );
    const identity = {
      runtimeId,
      keyId,
      requestId: randomUUID(),
      timestamp: Date.now(),
      nonce: randomBytes(32).toString("base64url"),
      method: "POST" as const,
      path: "/api/axiom/v1/send",
      body,
    };
    const signed = signAxiomRuntimeRequest(identity, privateKey);
    const response = await POST(new Request("https://engineering-director.test/api/axiom/v1/send", {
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
    }));
    expect(response.status).toBe(400);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("lookup_runtime_key");
  });

  it("rejects oversized request bodies while streaming", async () => {
    const response = await POST(new Request("https://engineering-director.test/api/axiom/v1/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: " ".repeat(16_385),
    }));
    expect(response.status).toBe(413);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects JSONP and other non-JSON media types", async () => {
    const request = signedRequest(message());
    const headers = new Headers(request.headers);
    headers.set("content-type", "application/jsonp");
    const response = await POST(new Request(request.url, {
      method: "POST",
      headers,
      body: await request.text(),
    }));
    expect(response.status).toBe(415);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects query-string variants of the signed route", async () => {
    const request = signedRequest(message());
    const changed = new Request("https://engineering-director.test/api/axiom/v1/send?scope=other", {
      method: "POST",
      headers: request.headers,
      body: await request.text(),
    });
    const response = await POST(changed);
    expect(response.status).toBe(404);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
