export type ConversationMemorySpeaker = "user" | "assistant" | "tool";
export type ConversationMemoryEvidence =
  | "explicit_user"
  | "source_backed"
  | "execution_backed"
  | "test_backed"
  | "inferred";
export type ConversationMemoryKind =
  | "user_constraint"
  | "user_fact"
  | "project_fact"
  | "decision"
  | "procedure"
  | "episode"
  | "open_loop"
  | "model_claim"
  | "verified_knowledge"
  | "hypothesis";

export interface ConversationMemoryCandidate {
  kind: ConversationMemoryKind;
  content: string;
  speaker: ConversationMemorySpeaker;
  sourceId: string;
  sourceRevision?: string;
  modelId?: string;
  evidence: ConversationMemoryEvidence;
  confidence: number;
  sensitivity: "public" | "project_confidential" | "sensitive";
  observedAt: string;
}

export type ConversationMemoryDisposition =
  | { eligible: true; kind: ConversationMemoryKind; evidence: ConversationMemoryEvidence; confidence: number; sourceId: string }
  | { eligible: false; reason: string };

const CREDENTIAL_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:postgres|postgresql|mysql):\/\/[^\s]+/i,
  /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token)\s*[:=]\s*[^\s]{8,}/i,
];

/**
 * Apply deterministic trust policy to a proposed memory before persistence.
 * This validates provenance and evidence labels; it does not decide whether
 * the candidate is semantically true or whether it should be extracted.
 */
export function assessConversationMemoryCandidate(
  candidate: ConversationMemoryCandidate,
): ConversationMemoryDisposition {
  if (!candidate.content.trim() || candidate.content.length > 8_000) {
    return { eligible: false, reason: "invalid_content" };
  }
  if (!candidate.sourceId.trim() || !Number.isFinite(Date.parse(candidate.observedAt))) {
    return { eligible: false, reason: "missing_or_invalid_provenance" };
  }
  if (!Number.isFinite(candidate.confidence) || candidate.confidence < 0 || candidate.confidence > 1) {
    return { eligible: false, reason: "invalid_confidence" };
  }
  if (CREDENTIAL_PATTERNS.some((pattern) => pattern.test(candidate.content))) {
    return { eligible: false, reason: "credential_material_rejected" };
  }
  if (candidate.sensitivity === "sensitive") {
    return { eligible: false, reason: "sensitive_memory_requires_separate_consent_flow" };
  }
  if (candidate.speaker === "user") {
    if (candidate.evidence !== "explicit_user") {
      return { eligible: false, reason: "user_source_requires_explicit_user_evidence" };
    }
    if (candidate.kind === "model_claim" || candidate.kind === "hypothesis") {
      return { eligible: false, reason: "user_source_cannot_be_model_claim_or_hypothesis" };
    }
  } else {
    if (candidate.evidence === "explicit_user") {
      return { eligible: false, reason: "model_or_tool_output_cannot_claim_user_authorship" };
    }
    if (candidate.kind === "user_constraint" || candidate.kind === "user_fact") {
      return { eligible: false, reason: "model_or_tool_output_cannot_create_user_memory" };
    }
    if (candidate.evidence === "inferred" && candidate.kind !== "hypothesis") {
      return { eligible: false, reason: "inferred_model_output_must_remain_hypothesis" };
    }
    if (candidate.kind === "verified_knowledge" &&
        candidate.evidence !== "source_backed" &&
        candidate.evidence !== "execution_backed" &&
        candidate.evidence !== "test_backed") {
      return { eligible: false, reason: "verified_knowledge_requires_independent_evidence" };
    }
  }
  if (candidate.confidence < 0.8 && candidate.kind !== "hypothesis") {
    return { eligible: false, reason: "confidence_below_memory_threshold" };
  }
  return {
    eligible: true,
    kind: candidate.kind,
    evidence: candidate.evidence,
    confidence: candidate.confidence,
    sourceId: candidate.sourceId,
  };
}
