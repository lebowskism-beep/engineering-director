export type ProviderPoolId = "nvidia-nim" | "gemini" | "groq" | "cloudflare";
export type AgentTaskTier = "reasoning" | "workhorse" | "compact" | "small";
export type DataClassification = "public" | "non-sensitive" | "sensitive";
export type ProviderAvailability = "ready" | "quota-exhausted" | "unavailable" | "disabled";

export interface ProviderPoolCandidate {
  provider: ProviderPoolId;
  modelId: string;
  availability: ProviderAvailability;
  internalEvaluationOnly?: boolean;
  dataUseDisclosure?: "provider-product-improvement";
  supportsToolCalling?: boolean;
}
