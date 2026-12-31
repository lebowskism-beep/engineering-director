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
const keyId = "axiom-result-test-key";
const grantId = randomUUID();
const deliveryId = randomUUID();
const taskId = randomUUID();
const correlationId = randomUUID();

function signedRequest(bodyValue: unknown): Request {
  const body = Buffer.from(JSON.stringify(bodyValue), "utf8");
  const signed = signAxiomRuntimeRequest({
    runtimeId, keyId, requestId: randomUUID(), timestamp: Date.now(),
    nonce: randomBytes(32).toString("base64url"), method: "POST",
    path: "/api/axiom/v1/result", body,
  }, privateKey);
  return new Request("https://engineering-director.test/api/axiom/v1/result", {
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

const completion = {
  grantId,
  protocolVersion: 1,
  messageType: "task_completion_request",
  deliveryId,
  leaseToken: randomBytes(36).toString("hex"),
  fencingGeneration: 2,
  result: {
    protocolVersion: 1,
    messageType: "task_result",
    taskId,
    correlationId,
    status: "succeeded",
    output: "Qwen completed the requested task.",
    runtimeVersion: "0.1.0",
    model: "qwen35-9b-8k:latest",
    completedAt: Date.now(),
  },
};

describe("Axiom signed task result endpoint", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("lookup_runtime_key")) {
        return { rows: [{ runtimeStatus: "active", keyStatus: "active", publicKeyPem }] };
      }
      return { rows: [{ taskId }] };
    });
  });

  it("authenticates the runtime and stores a result against its exact delivery fence", async () => {
    const response = await POST(signedRequest(completion));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ completed: true, taskId });
    expect(String(mockQuery.mock.calls[1]?.[0])).toContain("complete_task_for_axiom");
    expect(mockQuery.mock.calls[1]?.[1]?.[0]).toBe(runtimeId);
    expect(mockQuery.mock.calls[1]?.[1]?.[6]).toBe(deliveryId);
    expect(mockQuery.mock.calls[1]?.[1]?.[8]).toBe(2);
  });

  it("rejects malformed task result envelopes before database mutation", async () => {
    const response = await POST(signedRequest({
      ...completion,
      result: { ...completion.result, status: "unknown" },
    }));
    expect(response.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("maps a lost or stale task lease to conflict", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ runtimeStatus: "active", keyStatus: "active", publicKeyPem }] })
      .mockRejectedValueOnce(Object.assign(new Error("lease lost"), { code: "55000" }));
    const response = await POST(signedRequest(completion));
    expect(response.status).toBe(409);
  });
});
