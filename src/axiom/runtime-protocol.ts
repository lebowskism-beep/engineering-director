import { z } from "zod";

export const AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION = 1 as const;
export const AXIOM_RUNTIME_MAX_MESSAGE_BYTES = 16_384;

const uuid = z.string().uuid();
const capabilityName = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/);
const boundedText = (max: number) => z.string().min(1).max(max);

export const AxiomSelfAssessmentRequestSchema = z.object({
  grantId: uuid,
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

export const AxiomPollRequestSchema = z.object({
  grantId: uuid,
  protocolVersion: z.literal(AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION),
  messageType: z.literal("poll_request"),
  leaseSeconds: z.number().int().min(10).max(300),
}).strict();

export type AxiomPollRequest = z.infer<typeof AxiomPollRequestSchema>;

export const AxiomAckRequestSchema = z.object({
  grantId: uuid,
  protocolVersion: z.literal(AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION),
  messageType: z.literal("ack_request"),
  deliveryId: uuid,
  leaseToken: z.string().length(72).regex(/^[0-9a-f-]{72}$/i),
  fencingGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();

export type AxiomAckRequest = z.infer<typeof AxiomAckRequestSchema>;

export const AxiomRenewRequestSchema = z.object({
  grantId: uuid,
  protocolVersion: z.literal(AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION),
  messageType: z.literal("lease_renew_request"),
  deliveryId: uuid,
  leaseToken: z.string().length(72).regex(/^[0-9a-f-]{72}$/i),
  fencingGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  leaseSeconds: z.number().int().min(10).max(300),
}).strict();

export type AxiomRenewRequest = z.infer<typeof AxiomRenewRequestSchema>;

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
function parseJsonWithoutDuplicateKeys(text: string): unknown {
  let offset = 0;

  const skipWhitespace = () => {
    while (offset < text.length && /[\t\n\r ]/.test(text[offset]!)) offset += 1;
  };

  const parseStringToken = (): string => {
    const start = offset;
    if (text[offset] !== '"') throw new Error("Expected a JSON string.");
    offset += 1;
    while (offset < text.length) {
      const character = text[offset]!;
      if (character === '"') {
        offset += 1;
        return JSON.parse(text.slice(start, offset)) as string;
      }
      if (character === "\\") {
        offset += 2;
      } else {
        if (character.charCodeAt(0) < 0x20) {
          throw new Error("JSON strings cannot contain unescaped control characters.");
        }
        offset += 1;
      }
    }
    throw new Error("Unterminated JSON string.");
  };

  const parseValue = (depth: number): void => {
    if (depth > 64) throw new Error("JSON nesting exceeds the supported depth.");
    skipWhitespace();
    const character = text[offset];
    if (character === "{") {
      offset += 1;
      skipWhitespace();
      const keys = new Set<string>();
      if (text[offset] === "}") {
        offset += 1;
        return;
      }
      while (offset < text.length) {
        skipWhitespace();
        const key = parseStringToken();
        if (keys.has(key)) throw new Error("Duplicate JSON object key.");
        keys.add(key);
        skipWhitespace();
        if (text[offset] !== ":") throw new Error("Expected a colon after a JSON object key.");
        offset += 1;
        parseValue(depth + 1);
        skipWhitespace();
        if (text[offset] === "}") {
          offset += 1;
          return;
        }
        if (text[offset] !== ",") throw new Error("Expected a comma between JSON object members.");
        offset += 1;
      }
      throw new Error("Unterminated JSON object.");
    }
    if (character === "[") {
      offset += 1;
      skipWhitespace();
      if (text[offset] === "]") {
        offset += 1;
        return;
      }
      while (offset < text.length) {
        parseValue(depth + 1);
        skipWhitespace();
        if (text[offset] === "]") {
          offset += 1;
          return;
        }
        if (text[offset] !== ",") throw new Error("Expected a comma between JSON array values.");
        offset += 1;
      }
      throw new Error("Unterminated JSON array.");
    }
    if (character === '"') {
      parseStringToken();
      return;
    }

    const start = offset;
    while (
      offset < text.length &&
      !/[\s,\]}]/.test(text[offset]!)
    ) {
      offset += 1;
    }
    if (offset === start) throw new Error("Expected a JSON value.");
  };

  parseValue(0);
  skipWhitespace();
  if (offset !== text.length) throw new Error("Unexpected trailing JSON content.");
  return JSON.parse(text) as unknown;
}

export function parseAxiomMessageBytes(raw: Uint8Array): unknown {
  if (raw.byteLength > AXIOM_RUNTIME_MAX_MESSAGE_BYTES) {
    throw new Error("Axiom message exceeds the maximum byte size.");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    throw new Error("Axiom message is not valid UTF-8.");
  }
  try {
    return parseJsonWithoutDuplicateKeys(text);
  } catch {
    throw new Error("Axiom message is invalid JSON or contains duplicate object keys.");
  }
}

export function parseAxiomSelfAssessmentRequest(
  raw: Uint8Array,
): AxiomSelfAssessmentRequest {
  return AxiomSelfAssessmentRequestSchema.parse(parseAxiomMessageBytes(raw));
}

export function parseAxiomPollRequest(raw: Uint8Array): AxiomPollRequest {
  return AxiomPollRequestSchema.parse(parseAxiomMessageBytes(raw));
}

export function parseAxiomAckRequest(raw: Uint8Array): AxiomAckRequest {
  return AxiomAckRequestSchema.parse(parseAxiomMessageBytes(raw));
}

export function parseAxiomRenewRequest(raw: Uint8Array): AxiomRenewRequest {
  return AxiomRenewRequestSchema.parse(parseAxiomMessageBytes(raw));
}

export function parseAxiomSelfAssessmentResponse(
  raw: Uint8Array,
): AxiomSelfAssessmentResponse {
  return AxiomSelfAssessmentResponseSchema.parse(parseAxiomMessageBytes(raw));
}
