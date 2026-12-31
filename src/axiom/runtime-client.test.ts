import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { verifyAxiomRuntimeRequest } from "./runtime-auth.js";
import {
  AxiomRuntimeClient,
  AxiomRuntimeHttpError,
  AxiomRuntimeResponseTooLargeError,
} from "./runtime-client.js";

const runtimeId = "25000000-0000-4000-8000-000000000001";
const grantId = "35000000-0000-4000-8000-000000000001";
const correlationId = "45000000-0000-4000-8000-000000000001";
const deliveryId = "55000000-0000-4000-8000-000000000001";
const messageId = "65000000-0000-4000-8000-000000000001";
const fixedNow = 1_798_668_096_000;

function fixture() {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey;
  const fetch = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = Buffer.from(init?.body as Uint8Array);
    const signed = {
      runtimeId: headers.get("x-axiom-runtime-id") ?? "",
      keyId: headers.get("x-axiom-key-id") ?? "",
      requestId: headers.get("x-axiom-request-id") ?? "",
      timestamp: Number(headers.get("x-axiom-timestamp")),
      nonce: headers.get("x-axiom-nonce") ?? "",
      method: "POST" as const,
      path: url.pathname,
      bodySha256: headers.get("x-axiom-body-sha256") ?? "",
      signature: headers.get("x-axiom-signature") ?? "",
    };
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("accept")).toBe("application/json");
    expect(init?.cache).toBe("no-store");
    expect(init?.redirect).toBe("error");
    expect(verifyAxiomRuntimeRequest({ ...signed, body }, { publicKey, now: fixedNow })).toBe(true);
    return Response.json({ accepted: true, messageId, created: true, replayed: false }, { status: 201 });
  });
  const client = new AxiomRuntimeClient({
    baseUrl: "https://engineering.example.test",
    runtimeId,
    keyId: "axiom-key-01",
    privateKey: pair.privateKey,
    fetch: fetch as typeof globalThis.fetch,
    now: () => fixedNow,
    requestId: () => "75000000-0000-4000-8000-000000000001",
    nonce: () => "A".repeat(43),
  });
  return { client, fetch };
}

describe("AxiomRuntimeClient", () => {
  it("sends grant-bound self-assessment requests with a verifiable Ed25519 envelope", async () => {
    const { client, fetch } = fixture();
    const result = await client.sendSelfAssessmentRequest({
      grantId,
      correlationId,
      idempotencyKey: "85000000-0000-4000-8000-000000000001",
      prompt: "Assess current capabilities and blockers.",
      runtimeVersion: "axiom-runtime-test",
      reportedCapabilities: ["message.send", "message.receive"],
    });

    expect(result).toEqual({ accepted: true, messageId, created: true, replayed: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://engineering.example.test/api/axiom/v1/send");
    expect(JSON.parse(Buffer.from(init?.body as Uint8Array).toString("utf8"))).toMatchObject({
      grantId,
      protocolVersion: 1,
      messageType: "self_assessment_request",
      correlationId,
    });
  });

  it("polls, renews and acknowledges the exact delivery fence", async () => {
    const { client, fetch } = fixture();
    const response = {
      protocolVersion: 1,
      messageType: "self_assessment_response",
      correlationId,
      runtimeVersion: "axiom-runtime-test",
      capabilities: [],
      blockers: [],
      requiredTools: [],
      requiredPermissions: [],
      safeActionsAvailableNow: [],
      proposedNextSteps: [],
      confidence: "medium",
      confidenceEvidence: ["Runtime adapter contract test."],
    };
    const delivery = {
      deliveryId,
      messageId,
      grantId,
      correlationId,
      leaseToken: "a".repeat(72),
      fencingGeneration: 3,
      messageExpiresAt: "2026-12-30 23:00:00+00",
      leaseExpiresAt: "2026-12-30 22:30:00+00",
      response,
    };
    fetch.mockImplementationOnce(async () => Response.json({ accepted: true, delivery }));
    await expect(client.pollInbox(grantId, 90)).resolves.toMatchObject({
      deliveryId,
      grantId,
      fencingGeneration: 3,
      response: { correlationId },
    });

    fetch.mockImplementationOnce(async () => Response.json({ renewed: true, leaseExpiresAt: "2026-12-30 22:31:00+00" }));
    await expect(client.renewLease({
      grantId, deliveryId, leaseToken: "a".repeat(72), fencingGeneration: 3,
    }, 90)).resolves.toBe("2026-12-30 22:31:00+00");

    fetch.mockImplementationOnce(async () => Response.json({ acknowledged: true, messageId }));
    await expect(client.acknowledge({
      grantId, deliveryId, leaseToken: "a".repeat(72), fencingGeneration: 3,
    })).resolves.toBe(messageId);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("polls and validates a Nova-originated task delivery", async () => {
    const { client, fetch } = fixture();
    const task = {
      grantId,
      protocolVersion: 1,
      messageType: "task_request",
      taskId: "95000000-0000-4000-8000-000000000001",
      correlationId,
      idempotencyKey: "96000000-0000-4000-8000-000000000001",
      prompt: "Summarize the local runtime status.",
      issuedAt: fixedNow - 1_000,
      expiresAt: fixedNow + 300_000,
    };
    fetch.mockImplementationOnce(async () => Response.json({
      accepted: true,
      delivery: {
        deliveryId, messageId, grantId, correlationId,
        leaseToken: "a".repeat(72),
        fencingGeneration: 4,
        messageExpiresAt: "2026-12-31 23:00:00+00",
        leaseExpiresAt: "2026-12-31 22:30:00+00",
        task,
      },
    }));
    await expect(client.pollInbox(grantId, 90)).resolves.toMatchObject({
      deliveryId,
      grantId,
      fencingGeneration: 4,
      task: { messageType: "task_request", taskId: task.taskId, prompt: task.prompt },
    });
  });

  it("submits a correlated task result through the signed completion endpoint", async () => {
    const { client, fetch } = fixture();
    const taskResult = {
      protocolVersion: 1 as const,
      messageType: "task_result" as const,
      taskId: "95000000-0000-4000-8000-000000000001",
      correlationId,
      status: "succeeded" as const,
      output: "Qwen completed the task.",
      runtimeVersion: "axiom-runtime-test",
      model: "qwen35-9b-8k:latest",
      completedAt: fixedNow,
    };
    fetch.mockImplementationOnce(async () => Response.json({ completed: true, taskId: taskResult.taskId }));
    await expect(client.completeTask({
      grantId, deliveryId, leaseToken: "a".repeat(72), fencingGeneration: 4,
    }, taskResult)).resolves.toBe(taskResult.taskId);
    expect(String(fetch.mock.calls[0]![0])).toBe("https://engineering.example.test/api/axiom/v1/result");
    expect(JSON.parse(Buffer.from(fetch.mock.calls[0]![1]?.body as Uint8Array).toString("utf8"))).toMatchObject({
      messageType: "task_completion_request",
      grantId,
      deliveryId,
      result: taskResult,
    });
  });

  it("requires a private Ed25519 key and validates poll/lease inputs locally", async () => {
    const { privateKey: rsaPrivateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const { publicKey } = generateKeyPairSync("ed25519");
    expect(() => new AxiomRuntimeClient({
      baseUrl: "https://engineering.example.test",
      runtimeId,
      keyId: "axiom-key-01",
      privateKey: rsaPrivateKey,
    })).toThrow(/private Ed25519/);
    expect(() => new AxiomRuntimeClient({
      baseUrl: "https://engineering.example.test",
      runtimeId,
      keyId: "axiom-key-01",
      privateKey: publicKey,
    })).toThrow(/private Ed25519/);

    const { client, fetch } = fixture();
    await expect(client.pollInbox("not-a-uuid")).rejects.toThrow();
    await expect(client.pollInbox(grantId, 5)).rejects.toThrow();
    await expect(client.renewLease({
      grantId, deliveryId, leaseToken: "a".repeat(72), fencingGeneration: 1,
    }, 5)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects UTF-8 payloads that exceed the API's byte limit", async () => {
    const { client, fetch } = fixture();
    await expect(client.sendSelfAssessmentRequest({
      grantId,
      correlationId,
      idempotencyKey: "85000000-0000-4000-8000-000000000001",
      prompt: "漢".repeat(6_000),
      runtimeVersion: "axiom-runtime-test",
      reportedCapabilities: [],
    })).rejects.toThrow(/byte limit/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects insecure non-loopback HTTP and URL credentials", () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    expect(() => new AxiomRuntimeClient({
      baseUrl: "http://api.example.test",
      runtimeId,
      keyId: "axiom-key-01",
      privateKey,
    })).toThrow(/HTTPS/);
    expect(() => new AxiomRuntimeClient({
      baseUrl: "https://user:secret@engineering.example.test",
      runtimeId,
      keyId: "axiom-key-01",
      privateKey,
    })).toThrow(/HTTPS/);
    expect(() => new AxiomRuntimeClient({
      baseUrl: "http://127.0.0.1:3000",
      runtimeId,
      keyId: "axiom-key-01",
      privateKey,
    })).not.toThrow();
  });

  it("surfaces bounded HTTP errors without retrying signed operations", async () => {
    const { client, fetch } = fixture();
    fetch.mockImplementationOnce(async () => Response.json({ error: "The receive grant is not active." }, { status: 403 }));
    await expect(client.pollInbox(grantId)).rejects.toMatchObject({
      name: "AxiomRuntimeHttpError",
      status: 403,
      message: "The receive grant is not active.",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized API responses before parsing", async () => {
    const { client, fetch } = fixture();
    fetch.mockImplementationOnce(async () => new Response(new Uint8Array(32_769), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    await expect(client.pollInbox(grantId)).rejects.toBeInstanceOf(AxiomRuntimeResponseTooLargeError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects HTML proxy and login responses before JSON parsing", async () => {
    const { client, fetch } = fixture();
    fetch.mockImplementationOnce(async () => new Response("<html>sign in</html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }));
    await expect(client.pollInbox(grantId)).rejects.toThrow(/content type/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
