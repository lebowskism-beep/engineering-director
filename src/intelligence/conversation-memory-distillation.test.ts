import { describe, expect, it } from "vitest";
import { assessConversationMemoryCandidate, type ConversationMemoryCandidate } from "./conversation-memory-distillation.js";

const base: ConversationMemoryCandidate = {
  kind: "user_constraint",
  content: "Keep the pull request in draft.",
  speaker: "user",
  sourceId: "conversation:abc/message:123",
  evidence: "explicit_user",
  confidence: 1,
  sensitivity: "project_confidential",
  observedAt: "2026-12-29T00:00:00.000Z",
};

describe("conversation memory distillation policy", () => {
  it("accepts explicitly attributed user constraints", () => {
    expect(assessConversationMemoryCandidate(base)).toMatchObject({
      eligible: true, kind: "user_constraint", evidence: "explicit_user",
    });
  });

  it("rejects model output pretending to be user-authored", () => {
    expect(assessConversationMemoryCandidate({
      ...base, speaker: "assistant", modelId: "model-a",
    })).toMatchObject({ eligible: false, reason: "model_or_tool_output_cannot_claim_user_authorship" });
  });

  it("keeps unverified model assertions as hypotheses", () => {
    expect(assessConversationMemoryCandidate({
      ...base, kind: "hypothesis", speaker: "assistant", evidence: "inferred", modelId: "model-a",
    })).toMatchObject({ eligible: true, kind: "hypothesis", evidence: "inferred" });
    expect(assessConversationMemoryCandidate({
      ...base, kind: "project_fact", speaker: "assistant", evidence: "inferred", modelId: "model-a",
    })).toMatchObject({ eligible: false, reason: "inferred_model_output_must_remain_hypothesis" });
  });

  it("requires independent evidence for verified knowledge", () => {
    expect(assessConversationMemoryCandidate({
      ...base, kind: "verified_knowledge", speaker: "assistant", evidence: "source_backed", modelId: "model-a",
    })).toMatchObject({ eligible: true });
    expect(assessConversationMemoryCandidate({
      ...base, kind: "verified_knowledge", speaker: "assistant", evidence: "inferred", modelId: "model-a",
    })).toMatchObject({ eligible: false });
  });

  it("rejects secrets, sensitive content, malformed provenance, and weak facts", () => {
    expect(assessConversationMemoryCandidate({ ...base, content: "api_key=abcdefghijk" })).toMatchObject({ eligible: false, reason: "credential_material_rejected" });
    expect(assessConversationMemoryCandidate({ ...base, sensitivity: "sensitive" })).toMatchObject({ eligible: false, reason: "sensitive_memory_requires_separate_consent_flow" });
    expect(assessConversationMemoryCandidate({ ...base, sourceId: "" })).toMatchObject({ eligible: false, reason: "missing_or_invalid_provenance" });
    expect(assessConversationMemoryCandidate({ ...base, confidence: 0.5 })).toMatchObject({ eligible: false, reason: "confidence_below_memory_threshold" });
  });
});
