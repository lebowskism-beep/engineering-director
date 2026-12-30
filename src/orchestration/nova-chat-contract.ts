import { createHash } from "node:crypto";
import { z } from "zod";

const UUID = z.string().uuid();

export const NovaChatAssignmentSchema = z.object({
  protocolVersion: z.literal(1),
  assignmentId: UUID,
  conversationId: UUID,
  turnId: UUID,
  projectId: UUID.nullable(),
  tenantId: UUID,
  workspaceId: UUID.nullable(),
  correlationId: UUID,
  idempotencyKey: z.string().min(1).max(200),
  laneId: z.literal("nova-chat"),
  transport: z.enum(["interactive-handoff", "direct-free-provider"]),
  billingPolicy: z.literal("free-only"),
  privacyClass: z.enum(["public", "project-confidential"]),
  userMessage: z.string().min(1).max(24_000),
  context: z.array(z.object({
    kind: z.enum(["project-brief", "decision", "task-summary", "file-excerpt", "prior-turn"]),
    referenceId: z.string().min(1).max(200),
    content: z.string().min(1).max(8_000),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }).strict()).max(40),
  contextPolicy: z.object({
    includeSecrets: z.literal(false),
    includeUnrelatedProjects: z.literal(false),
    maxContextBytes: z.number().int().min(0).max(128_000),
  }).strict(),
  maxResponseChars: z.number().int().min(1_000).max(24_000),
  expiresAt: z.string().datetime({ offset: true }),
}).strict().superRefine((assignment, context) => {
  for (const [index, item] of assignment.context.entries()) {
    const actual = createHash("sha256").update(item.content, "utf8").digest("hex");
    if (actual !== item.sha256) {
      context.addIssue({ code: "custom", path: ["context", index, "sha256"], message: "Chat context digest does not match its content." });
    }
  }
  if (Buffer.byteLength(JSON.stringify(assignment.context), "utf8") > assignment.contextPolicy.maxContextBytes) {
    context.addIssue({ code: "custom", path: ["context"], message: "Chat context exceeds its declared byte budget." });
  }
  if (assignment.projectId !== null && assignment.workspaceId === null) {
    context.addIssue({ code: "custom", path: ["workspaceId"], message: "A project cannot be attached without a workspace." });
  }
});

export type NovaChatAssignment = z.infer<typeof NovaChatAssignmentSchema>;

/** Validate an assignment immediately before dispatch using the caller's clock. */
export function validateNovaChatAssignment(candidate: unknown, now: Date = new Date()): NovaChatAssignment {
  const assignment = NovaChatAssignmentSchema.parse(candidate);
  if (!Number.isFinite(now.getTime()) || Date.parse(assignment.expiresAt) <= now.getTime()) {
    throw new Error("Nova chat assignment has expired or has an invalid dispatch clock.");
  }
  return assignment;
}

export const NovaChatResultSchema = z.object({
  protocolVersion: z.literal(1),
  assignmentId: UUID,
  conversationId: UUID,
  turnId: UUID,
  correlationId: UUID,
  outcome: z.enum(["completed", "blocked", "failed", "awaiting_input"]),
  assistantMessage: z.string().max(24_000),
  provenance: z.object({
    provider: z.enum(["chatgpt-interactive", "verified-free-provider", "local-model"]),
    model: z.string().min(1).max(200),
    transport: z.enum(["interactive-handoff", "direct-free-provider"]),
    billingPolicy: z.literal("free-only"),
    executionClaim: z.literal("provider-reported"),
  }).strict(),
  contextReferencesUsed: z.array(z.string().min(1).max(200)).max(40),
  limitations: z.array(z.string().min(1).max(1_000)).max(30),
  completedAt: z.string().datetime({ offset: true }),
}).strict().superRefine((result, context) => {
  const expectedTransport = result.provenance.provider === "chatgpt-interactive"
    ? "interactive-handoff"
    : "direct-free-provider";
  if (result.provenance.transport !== expectedTransport) {
    context.addIssue({ code: "custom", path: ["provenance", "transport"], message: "Provider provenance does not match its transport mode." });
  }
  if (result.outcome === "completed" && result.assistantMessage.length === 0) {
    context.addIssue({ code: "custom", path: ["assistantMessage"], message: "Completed turns require an assistant response." });
  }
  if (result.outcome !== "completed" && result.assistantMessage.length > 0) {
    context.addIssue({ code: "custom", path: ["assistantMessage"], message: "Non-completed turns cannot publish an assistant response." });
  }
});

export type NovaChatResult = z.infer<typeof NovaChatResultSchema>;

/** Protocol validation only; authorization, cancellation, persistence, transport availability,
 * and idempotent transcript writes must be enforced by the caller.
 */
export function validateNovaChatResult(assignment: NovaChatAssignment, candidate: unknown): NovaChatResult {
  const a = NovaChatAssignmentSchema.parse(assignment);
  const result = NovaChatResultSchema.parse(candidate);
  if (result.assignmentId !== a.assignmentId || result.conversationId !== a.conversationId ||
      result.turnId !== a.turnId || result.correlationId !== a.correlationId) {
    throw new Error("Nova chat result does not match its assigned conversation turn.");
  }
  if (result.provenance.transport !== a.transport) throw new Error("Nova chat result transport does not match the assignment.");
  if (Date.parse(result.completedAt) > Date.parse(a.expiresAt)) throw new Error("Nova chat result was completed after the assignment expired.");
  if (result.assistantMessage.length > a.maxResponseChars) throw new Error("Nova chat response exceeds the assignment's response limit.");
  const permitted = new Set(a.context.map((item) => item.referenceId));
  if (result.contextReferencesUsed.some((reference) => !permitted.has(reference))) {
    throw new Error("Nova chat result cites context that was not included in the assignment.");
  }
  return result;
}
