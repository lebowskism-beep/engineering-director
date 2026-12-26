import {
  reserveProviderQuota,
  updateProviderQuotaReservation,
  type ProviderQuotaReservation,
  type ProviderQuotaResponseMetadata,
} from "./provider-quota-ledger.js";
import type { GroqAgentModelId } from "./model-catalog.js";

export interface GroqQuotaReservationInput {
  modelId: GroqAgentModelId;
  estimatedTokens: number;
  idempotencyKey: string;
}

export type GroqQuotaReservation = ProviderQuotaReservation;
export type GroqQuotaReserver = (input: GroqQuotaReservationInput) => Promise<GroqQuotaReservation>;

export async function reserveGroqQuota(
  input: GroqQuotaReservationInput,
): Promise<GroqQuotaReservation> {
  return reserveProviderQuota({
    policy: {
      providerId: "groq",
      modelId: input.modelId,
      quotaScope: "model",
      requestsPerMinute: 10,
      requestsPerDay: 100,
      tokensPerMinute: 8_000,
      tokensPerDay: 200_000,
      dailyWindow: "provider-header",
    },
    idempotencyKey: input.idempotencyKey,
    estimatedTokens: input.estimatedTokens,
  });
}

export async function markGroqQuotaReservation(
  requestKey: string,
  status: "submitted" | "response_received" | "ambiguous",
  metadata?: ProviderQuotaResponseMetadata,
): Promise<void> {
  return updateProviderQuotaReservation(requestKey, status, metadata);
}
