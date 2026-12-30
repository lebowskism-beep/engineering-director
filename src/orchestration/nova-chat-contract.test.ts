import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { NovaChatAssignmentSchema, NovaChatResultSchema, validateNovaChatAssignment, validateNovaChatResult, type NovaChatAssignment } from "./nova-chat-contract.js";

function assignment(overrides: Partial<NovaChatAssignment> = {}): NovaChatAssignment {
  return {
    protocolVersion: 1,
    assignmentId: "10000000-0000-4000-8000-000000000001",
    conversationId: "20000000-0000-4000-8000-000000000002",
    turnId: "30000000-0000-4000-8000-000000000003",
    projectId: "40000000-0000-4000-8000-000000000004",
    tenantId: "50000000-0000-4000-8000-000000000005",
    workspaceId: "60000000-0000-4000-8000-000000000006",
    correlationId: "70000000-0000-4000-8000-000000000007",
    idempotencyKey: "chat-turn-1",
    laneId: "nova-chat",
    transport: "interactive-handoff",
    billingPolicy: "free-only",
    privacyClass: "project-confidential",
    userMessage: "Help plan the next implementation step.",
    context: [{ kind: "project-brief", referenceId: "brief-v3", content: "Build a responsive control center.", sha256: createHash("sha256").update("Build a responsive control center.", "utf8").digest("hex") }],
    contextPolicy: { includeSecrets: false, includeUnrelatedProjects: false, maxContextBytes: 16_000 },
    maxResponseChars: 8_000,
    expiresAt: "2026-12-29T23:00:00.000Z",
    ...overrides,
  };
}

function result(a: NovaChatAssignment, overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: 1,
    assignmentId: a.assignmentId,
    conversationId: a.conversationId,
    turnId: a.turnId,
    correlationId: a.correlationId,
    outcome: "completed",
    assistantMessage: "Start with the durable project-run aggregate.",
    provenance: { provider: "chatgpt-interactive", model: "ChatGPT", transport: a.transport, billingPolicy: "free-only", executionClaim: "provider-reported" },
    contextReferencesUsed: ["brief-v3"],
    limitations: [],
    completedAt: "2026-12-29T22:00:00.000Z",
    ...overrides,
  };
}

describe("Nova chat lane contract", () => {
  it("accepts a bounded free-only assignment", () => {
    expect(NovaChatAssignmentSchema.parse(assignment()).laneId).toBe("nova-chat");
  });
  it("rejects paid billing, secret inclusion, unknown fields, and invalid context byte budgets", () => {
    expect(NovaChatAssignmentSchema.safeParse({ ...assignment(), billingPolicy: "paid" }).success).toBe(false);
    expect(NovaChatAssignmentSchema.safeParse({ ...assignment(), contextPolicy: { ...assignment().contextPolicy, includeSecrets: true } }).success).toBe(false);
    expect(NovaChatAssignmentSchema.safeParse({ ...assignment(), unexpected: true }).success).toBe(false);
    expect(NovaChatAssignmentSchema.safeParse(assignment({ contextPolicy: { ...assignment().contextPolicy, maxContextBytes: 1 } })).success).toBe(false);
    expect(NovaChatAssignmentSchema.safeParse(assignment({ context: [], contextPolicy: { ...assignment().contextPolicy, maxContextBytes: 0 } })).success).toBe(false);
    expect(NovaChatAssignmentSchema.safeParse(assignment({ context: [], contextPolicy: { ...assignment().contextPolicy, maxContextBytes: 2 } })).success).toBe(true);
  });
  it("rejects expired assignments immediately before dispatch", () => {
    const a = assignment();
    expect(validateNovaChatAssignment(a, new Date("2026-12-29T22:00:00.000Z"))).toEqual(a);
    expect(() => validateNovaChatAssignment(a, new Date("2026-12-30T00:00:00.000Z"))).toThrow(/expired/);
    expect(() => validateNovaChatAssignment(a, new Date(Number.NaN))).toThrow(/dispatch clock/);
  });
  it("rejects context whose declared digest does not match its content", () => {
    const a = assignment();
    expect(NovaChatAssignmentSchema.safeParse({
      ...a,
      context: [{ ...a.context[0], content: "tampered project brief" }],
    }).success).toBe(false);
  });
  it("allows workspace-only scope and rejects project scope without a workspace", () => {
    expect(NovaChatAssignmentSchema.safeParse(assignment({ projectId: null, workspaceId: "60000000-0000-4000-8000-000000000006" })).success).toBe(true);
    expect(NovaChatAssignmentSchema.safeParse(assignment({ projectId: "40000000-0000-4000-8000-000000000004", workspaceId: null })).success).toBe(false);
  });
  it("accepts a matching result and records provider-reported provenance", () => {
    const a = assignment();
    expect(validateNovaChatResult(a, result(a)).provenance.executionClaim).toBe("provider-reported");
  });
  it("rejects mismatched turn, transport, expiry, response size, and unknown context refs", () => {
    const a = assignment();
    expect(() => validateNovaChatResult(a, result(a, { turnId: "30000000-0000-4000-8000-000000000009" }))).toThrow(/conversation turn/);
    expect(() => validateNovaChatResult(a, result(a, { provenance: { ...result(a).provenance, transport: "direct-free-provider" } }))).toThrow(/transport/);
    expect(() => validateNovaChatResult(assignment({ expiresAt: "2026-12-29T21:00:00.000Z" }), result(a))).toThrow(/expired/);
    expect(() => validateNovaChatResult(assignment({ maxResponseChars: 1_000 }), result(a, { assistantMessage: "x".repeat(1_001) }))).toThrow(/response limit/);
    expect(() => validateNovaChatResult(a, result(a, { contextReferencesUsed: ["unassigned-private-file"] }))).toThrow(/not included/);
  });
  it("rejects provider and transport combinations that misstate the handoff route", () => {
    const a = assignment();
    expect(NovaChatResultSchema.safeParse({
      ...result(a),
      provenance: { ...result(a).provenance, provider: "verified-free-provider", transport: "interactive-handoff" },
    }).success).toBe(false);
  });
  it("rejects misleading completion and paid provenance", () => {
    expect(NovaChatResultSchema.safeParse({ ...result(assignment()), outcome: "blocked", assistantMessage: "not a completion" }).success).toBe(false);
    expect(NovaChatResultSchema.safeParse({ ...result(assignment()), provenance: { ...result(assignment()).provenance, billingPolicy: "paid" } }).success).toBe(false);
  });
});
