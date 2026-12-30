import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }));
vi.mock("../db/transaction.js", () => ({
  withNovaMailboxDatabaseTransaction: vi.fn(async (work: (client: { query: typeof mockQuery }) => Promise<unknown>) =>
    work({ query: mockQuery })),
}));

import {
  claimNextNovaMailboxMessage,
  completeNovaMailboxDelivery,
  renewNovaMailboxLease,
} from "./nova-mailbox.js";

const runtimeId = "33000000-0000-4000-8000-000000000071";
const grantId = "44000000-0000-4000-8000-000000000071";
const correlationId = "66000000-0000-4000-8000-000000000071";
const deliveryId = "88000000-0000-4000-8000-000000000071";
const messageId = "55000000-0000-4000-8000-000000000071";
const leaseToken = "01234567-89ab-cdef-0123-456789abcdef01234567-89ab-cdef-0123-456789abcdef";

function requestPayload() {
  return {
    grantId,
    protocolVersion: 1,
    messageType: "self_assessment_request",
    correlationId,
    idempotencyKey: "77000000-0000-4000-8000-000000000071",
    prompt: "Report capabilities, blockers, and evidence.",
    runtimeVersion: "test-runtime",
    reportedCapabilities: ["plan.decompose"],
    observedAt: Date.now(),
  };
}

function responsePayload() {
  return {
    protocolVersion: 1,
    messageType: "self_assessment_response",
    correlationId,
    runtimeVersion: "nova-test",
    capabilities: [{ name: "plan.decompose", state: "implemented_tested", evidence: ["CI run 123 passed."] }],
    blockers: [],
    requiredTools: [],
    requiredPermissions: [],
    safeActionsAvailableNow: ["Continue bounded implementation."],
    proposedNextSteps: [{
      title: "Finish mailbox polling",
      description: "Implement authenticated Axiom receive operations.",
      acceptanceCriteria: ["Exact-head CI passes."],
    }],
    confidence: "high",
    confidenceEvidence: ["Exact-head tests passed."],
  };
}

describe("Nova mailbox service client", () => {
  beforeEach(() => mockQuery.mockReset());

  it("claims one validated, digest-checked Axiom request through the dedicated function", async () => {
    const bytes = Buffer.from(JSON.stringify(requestPayload()), "utf8");
    const digest = createHash("sha256").update(bytes).digest("hex");
    mockQuery.mockResolvedValueOnce({
      rows: [{
        deliveryId, messageId, leaseToken, fencingGeneration: "1",
        grantId, tenantId: "11000000-0000-4000-8000-000000000071",
        workspaceId: "22000000-0000-4000-8000-000000000071",
        correlationId, payloadBytes: bytes, payloadSha256: digest,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }],
    });

    const claim = await claimNextNovaMailboxMessage(60);
    expect(claim?.payload.grantId).toBe(grantId);
    expect(claim?.fencingGeneration).toBe(1);
    expect(claim?.payloadBytes.equals(bytes)).toBe(true);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("axiom_private.claim_next_for_nova");
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([60]);
  });

  it("rejects a claimed payload whose bytes do not match its stored digest", async () => {
    const bytes = Buffer.from(JSON.stringify(requestPayload()), "utf8");
    mockQuery.mockResolvedValueOnce({
      rows: [{
        deliveryId, messageId, leaseToken, fencingGeneration: "1",
        grantId, tenantId: "11000000-0000-4000-8000-000000000071",
        workspaceId: "22000000-0000-4000-8000-000000000071",
        correlationId, payloadBytes: bytes, payloadSha256: "0".repeat(64),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }],
    });
    await expect(claimNextNovaMailboxMessage()).rejects.toThrow("digest does not match");
  });

  it("returns null for an empty queue", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await expect(claimNextNovaMailboxMessage()).resolves.toBeNull();
  });

  it("renews only the specified fenced lease", async () => {
    const expiry = new Date(Date.now() + 60_000).toISOString();
    mockQuery.mockResolvedValueOnce({ rows: [{ leaseExpiresAt: expiry }] });
    await expect(renewNovaMailboxLease({
      deliveryId, leaseToken, fencingGeneration: 2, leaseSeconds: 60,
    })).resolves.toBe(expiry);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("axiom_private.renew_nova_lease");
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([deliveryId, leaseToken, 2, 60]);
  });

  it("validates the strict Nova response and atomically stores its Axiom reply", async () => {
    const bytes = Buffer.from(JSON.stringify(responsePayload()), "utf8");
    mockQuery.mockResolvedValueOnce({ rows: [{ replyMessageId: messageId }] });
    await expect(completeNovaMailboxDelivery({
      deliveryId, leaseToken, fencingGeneration: 2, correlationId, responseBytes: bytes,
    })).resolves.toBe(messageId);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("axiom_private.complete_nova_delivery");
    expect(mockQuery.mock.calls[0]?.[1]?.[5]).toBe(createHash("sha256").update(bytes).digest("hex"));
  });

  it("rejects malformed or mismatched response protocol before database access", async () => {
    const invalid = Buffer.from(JSON.stringify({ ...responsePayload(), correlationId: "33000000-0000-4000-8000-000000000072" }), "utf8");
    await expect(completeNovaMailboxDelivery({
      deliveryId, leaseToken, fencingGeneration: 2, correlationId: "33000000-0000-4000-8000-000000000072", responseBytes: invalid,
    })).rejects.toThrow();
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
