import { describe, expect, it } from "vitest";
import {
  AXIOM_RUNTIME_MAX_MESSAGE_BYTES,
  parseAxiomSelfAssessmentRequest,
  parseAxiomSelfAssessmentResponse,
  AxiomPollRequestSchema,
  AxiomAckRequestSchema,
  AxiomRenewRequestSchema,
  type AxiomSelfAssessmentRequest,
  type AxiomSelfAssessmentResponse,
} from "./runtime-protocol.js";

const request: AxiomSelfAssessmentRequest = {
  grantId: "30000000-0000-4000-8000-000000000003",
  protocolVersion: 1,
  messageType: "self_assessment_request",
  correlationId: "10000000-0000-4000-8000-000000000001",
  idempotencyKey: "20000000-0000-4000-8000-000000000002",
  prompt: "Report implemented capabilities, blockers, and what you need.",
  runtimeVersion: "0.1.0",
  reportedCapabilities: ["plan.decompose", "repo.read"],
  observedAt: 1_800_000_000_000,
};

const response: AxiomSelfAssessmentResponse = {
  protocolVersion: 1,
  messageType: "self_assessment_response",
  correlationId: request.correlationId,
  runtimeVersion: "0.1.0",
  capabilities: [{
    name: "plan.decompose",
    state: "implemented_tested",
    evidence: ["test-run:123", "commit:abcdef0"],
  }],
  blockers: ["No paired execution worker."],
  requiredTools: ["repository.read"],
  requiredPermissions: ["workspace.read"],
  safeActionsAvailableNow: ["Inspect an approved repository snapshot."],
  proposedNextSteps: [{
    title: "Connect a local worker",
    description: "Pair an operator-approved WSL2 worker.",
    acceptanceCriteria: ["Worker identity is verified.", "A synthetic test completes."],
  }],
  confidence: "medium",
  confidenceEvidence: ["Unit tests pass; no end-to-end runtime run exists."],
};

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8");

describe("Axiom self-assessment message protocol", () => {
  it("parses a valid bounded request and response", () => {
    expect(parseAxiomSelfAssessmentRequest(bytes(request))).toEqual(request);
    expect(parseAxiomSelfAssessmentResponse(bytes(response))).toEqual(response);
  });

  it("validates bounded poll and fenced acknowledgement requests", () => {
    expect(AxiomPollRequestSchema.parse({
      grantId: request.grantId,
      protocolVersion: 1,
      messageType: "poll_request",
      leaseSeconds: 60,
    })).toMatchObject({ messageType: "poll_request", leaseSeconds: 60 });

    expect(AxiomAckRequestSchema.parse({
      grantId: request.grantId,
      protocolVersion: 1,
      messageType: "ack_request",
      deliveryId: "40000000-0000-4000-8000-000000000004",
      leaseToken: "01234567-89ab-cdef-0123-456789abcdef01234567-89ab-cdef-0123-456789abcdef",
      fencingGeneration: 2,
    })).toMatchObject({ messageType: "ack_request", fencingGeneration: 2 });
  });

  it("validates bounded lease-renewal requests", () => {
    expect(AxiomRenewRequestSchema.parse({
      grantId: request.grantId, protocolVersion: 1,
      messageType: "lease_renew_request",
      deliveryId: "40000000-0000-4000-8000-000000000004",
      leaseToken: "01234567-89ab-cdef-0123-456789abcdef01234567-89ab-cdef-0123-456789abcdef",
      fencingGeneration: 2, leaseSeconds: 120,
    })).toMatchObject({ messageType: "lease_renew_request", leaseSeconds: 120 });
    expect(() => AxiomRenewRequestSchema.parse({
      grantId: request.grantId, protocolVersion: 1,
      messageType: "lease_renew_request",
      deliveryId: "40000000-0000-4000-8000-000000000004",
      leaseToken: "short", fencingGeneration: 0, leaseSeconds: 301,
    })).toThrow();
  });

  it("rejects out-of-range poll leases and malformed acknowledgement fences", () => {
    expect(() => AxiomPollRequestSchema.parse({
      grantId: request.grantId, protocolVersion: 1,
      messageType: "poll_request", leaseSeconds: 301,
    })).toThrow();
    expect(() => AxiomAckRequestSchema.parse({
      grantId: request.grantId, protocolVersion: 1,
      messageType: "ack_request",
      deliveryId: "40000000-0000-4000-8000-000000000004",
      leaseToken: "short", fencingGeneration: 0,
    })).toThrow();
  });

  it("rejects unknown fields rather than silently accepting extra authority", () => {
    expect(() => parseAxiomSelfAssessmentRequest(bytes({
      ...request,
      workspaceId: "30000000-0000-4000-8000-000000000003",
    }))).toThrow();
  });

  it("rejects duplicate JSON keys, including escaped-equivalent keys", () => {
    const duplicate = Buffer.from(
      '{"grantId":"30000000-0000-4000-8000-000000000003",' +
      '"protocolVersion":1,"messageType":"self_assessment_request",' +
      '"correlationId":"10000000-0000-4000-8000-000000000001",' +
      '"idempotencyKey":"20000000-0000-4000-8000-000000000002",' +
      '"prompt":"first","pro\\u006dpt":"second","runtimeVersion":"0.1.0",' +
      '"reportedCapabilities":[],"observedAt":1800000000000}',
      "utf8",
    );
    expect(() => parseAxiomSelfAssessmentRequest(duplicate)).toThrow(/duplicate object keys/);
  });

  it("rejects duplicate keys inside nested response objects", () => {
    const duplicate = JSON.stringify(response).replace(
      '"name":"plan.decompose"',
      '"name":"plan.decompose","na\\u006de":"other"',
    );
    expect(() => parseAxiomSelfAssessmentResponse(Buffer.from(duplicate, "utf8")))
      .toThrow(/duplicate object keys/);
  });

  it("rejects oversized and invalid UTF-8 messages", () => {
    expect(() => parseAxiomSelfAssessmentRequest(Buffer.alloc(AXIOM_RUNTIME_MAX_MESSAGE_BYTES + 1)))
      .toThrow(/maximum byte size/);
    expect(() => parseAxiomSelfAssessmentRequest(Buffer.from([0xff, 0xfe])))
      .toThrow(/valid UTF-8/);
  });

  it("rejects invalid response state labels and oversized nested values", () => {
    expect(() => parseAxiomSelfAssessmentResponse(bytes({
      ...response,
      capabilities: [{ ...response.capabilities[0], state: "approved" }],
    }))).toThrow();
    expect(() => parseAxiomSelfAssessmentResponse(bytes({
      ...response,
      blockers: ["x".repeat(401)],
    }))).toThrow();
  });
});
