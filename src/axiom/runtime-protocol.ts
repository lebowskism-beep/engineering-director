import { z } from "zod";

export const AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION = 1 as const;
export const AXIOM_RUNTIME_MAX_MESSAGE_BYTES = 16_384;

const uuid = z.string().uuid();
const capabilityName = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/);
const boundedText = (max: number) => z.string().min(1).max(max);

export const AxiomSelfAssessmentRequestSchema = z.object({
  protocolVersion: z.literal(AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION),
  messageType: z.literal("self_assessment_request"),
  correlationId: uuid,
  idempotencyKey: uuid,
  prompt: boundedText(6_000),
  runtimeVersion: boundedText(80),
  reportedCapabilities: z.array(capabilityName).max(32),
  observedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}).strict();

export type AxiomSelfAssessmentRequest = z.infer<typeof AxiomSelfAssessmentRequestSchema>;

const capabilityAssessment = z.object({
  name: capabilityName,
  state: z.enum(["implemented_tested", "implemented_unverified", "proposed", "unavailable"]),
  evidence: z.array(boundedText(240)).max(8),
}).strict();

const nextStep = z.object({
  title: boundedText(120),
  description: boundedText(600),
  acceptanceCriteria: z.array(boundedText(240)).min(1).max(8),
}).strict();

export const AxiomSelfAssessmentResponseSchema = z.object({
  protocolVersion: z.literal(AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION),
  messageType: z.literal("self_assessment_response"),
  correlationId: uuid,
  runtimeVersion: boundedText(80),
  capabilities: z.array(capabilityAssessment).max(32),
  blockers: z.array(boundedText(400)).max(24),
  requiredTools: z.array(capabilityName).max(32),
  requiredPermissions: z.array(capabilityName).max(32),
  safeActionsAvailableNow: z.array(boundedText(300)).max(24),
  proposedNextSteps: z.array(nextStep).max(12),
  confidence: z.enum(["low", "medium", "high"]),
  confidenceEvidence: z.array(boundedText(300)).max(12),
}).strict();

export type AxiomSelfAssessmentResponse = z.infer<typeof AxiomSelfAssessmentResponseSchema>;

/**
 * Validate the exact UTF-8 JSON bytes received from the mailbox. The caller
 * must hash/store these same bytes and must not parse then silently reserialize
 * a different representation before signature or idempotency checks.
 */
export function parseAxiomSelfAssessmentRequest(
  raw: Uint8Array,
): AxiomSelfAssessmentRequest {
  if (raw.byteLength > AXIOM_RUNTIME_MAX_MESSAGE_BYTES) {
    throw new Error("Axiom message exceeds the maximum byte size.");
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new Error("Axiom message is not valid UTF-8 JSON.");
  }
  return AxiomSelfAssessmentRequestSchema.parse(value);
}

export function parseAxiomSelfAssessmentResponse(
  raw: Uint8Array,
): AxiomSelfAssessmentResponse {
  if (raw.byteLength > AXIOM_RUNTIME_MAX_MESSAGE_BYTES) {
    throw new Error("Axiom message exceeds the maximum byte size.");
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new Error("Axiom message is not valid UTF-8 JSON.");
  }
  return AxiomSelfAssessmentResponseSchema.parse(value);
}
