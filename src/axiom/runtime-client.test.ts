import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AxiomRuntimeClient, AxiomRuntimeHttpError } from "./runtime-client.js";
import { verifyAxiomRuntimeRequest } from "./runtime-auth.js";

const runtimeId = "10000000-0000-4000-8000-000000000001";
const grantId = "20000000-0000-4000-8000-000000000002";
const correlationId = "30000000-0000-4000-8000-000000000003";
const messageId = "40000000-0000-4000-8000-000000000004";
const requestId = "50000000-0000-4000-8000-000000000005";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");

function client(fetchImpl: typeof fetch, baseUrl = "https://axiom.example.test") {
  return new AxiomRuntimeClient({
    baseUrl,
    runtimeId,
    keyId: "runtime-key-1",
    privateKey,
    fetchImpl,
    now: () => 1_798_000_000_000,
    randomBytes: (size) => new Uint8Array(size).fill(0x42),
    randomUUID: () => requestId,
  });
}

function selfAssessmentRequest() {
  return {
    grantId,
    protocolVersion: 1 as const,
    messageType: "self_assessment_request" as const,
    correlationId,
    idempotencyKey: "60000000-0000-4000-8000-000000000006",
    prompt: "Report verified runtime capabilities.",
    runtimeVersion: "0.1.0",
    reportedCapabilities: ["mailbox.send", "mailbox.receive"],
    observedAt: 1_798_000_000_000,
  };
}

describe("AxiomRuntimeClient", () => {
  it("signs the exact request bytes and sends only to the canonical HTTPS origin", async () => {
    let captured: { url: URL; init: RequestInit } | undefined;
    const api = client(async (input, init) => {
      captured = { url: new URL(String(input)), init: init ?? {} };
      return Response.json({ accepted: true, messageId, created: true, replayed: false }, { status: 201 });
    });

    const result = await api.send(selfAssessmentRequest());
    expect(result).toEqual({ accepted: true, messageId, created: true, replayed: false });
    expect(captured?.url.href).toBe("https://axiom.example.test/api/axiom/v1/send");
    expect(captured?.init.redirect).toBe("error");
    expect(captured?.init.cache).toBe("no-store");
    const headers = new Headers(captured?.init.headers);
    const body = new Uint8Array(captured?.init.body as Uint8Array);
    expect(verifyAxiomRuntimeRequest({
      runtimeId: headers.get("x-axiom-runtime-id")!,
      keyId: headers.get("x-axiom-key-id")!,
      requestId: headers.get("x-axiom-request-id")!,
      timestamp: Number(headers.get("x-axiom-timestamp")),
      nonce: headers.get("x-axiom-nonce")!,
      method: "POST",
      path: "/api/axiom/v1/send",
      bodySha256: headers.get("x-axiom-body-sha256")!,
      signature: headers.get("x-axiom-signature")!,
      body,
    }, { publicKey, now: 1_798_000_000_000 })).toBe(true);
  });

  it("polls an empty inbox without inventing a delivery", async () => {
    const api = client(async () => Response.json({ accepted: true, delivery: null }));
    expect(await api.poll({
      grantId,
      protocolVersion: 1,
      messageType: "poll_request",
      leaseSeconds: 60,
    })).toBeNull();
  });

  it("validates message payloads before network access", async () => {
    let called = false;
    const api = client(async () => {
      called = true;
      return Response.json({});
    });
    await expect(api.send({ ...selfAssessmentRequest(), reportedCapabilities: ["../shell"] }))
      .rejects.toThrow();
    expect(called).toBe(false);
  });

  it("rejects insecure non-loopback HTTP and non-origin base URLs", () => {
    expect(() => client(async () => Response.json({}), "http://axiom.example.test")).toThrow(/HTTPS/);
    expect(() => client(async () => Response.json({}), "https://axiom.example.test/path")).toThrow(/origin/);
    expect(() => client(async () => Response.json({}), "https://user:pass@axiom.example.test")).toThrow(/origin/);
  });

  it("surfaces bounded API errors without treating them as success", async () => {
    const api = client(async () => Response.json({ error: "runtime grant revoked" }, { status: 403 }));
    await expect(api.send(selfAssessmentRequest())).rejects.toMatchObject({
      name: "AxiomRuntimeHttpError",
      status: 403,
      message: "runtime grant revoked",
    } satisfies Partial<AxiomRuntimeHttpError>);
  });

  it("rejects malformed success responses", async () => {
    const api = client(async () => Response.json({ accepted: true, messageId: "not-a-uuid", created: true, replayed: false }));
    await expect(api.send(selfAssessmentRequest())).rejects.toThrow(/messageId/);
  });

  it("bounds response streaming before buffering the full response", async () => {
    const api = client(async () => new Response(new Uint8Array(32_769), {
      headers: { "content-type": "application/json" },
    }));
    await expect(api.send(selfAssessmentRequest())).rejects.toThrow(/exceeds the supported size/);
  });

  it("rejects unexpected response content types", async () => {
    const api = client(async () => new Response("<html>proxy error</html>", {
      headers: { "content-type": "text/html" },
    }));
    await expect(api.send(selfAssessmentRequest())).rejects.toThrow(/content type/);
  });
});
