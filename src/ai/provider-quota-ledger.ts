import { withDatabaseTransaction } from "../db/transaction.js";

export type QuotaDailyWindow = "provider-header" | "rolling-24h" | "utc-calendar-day" | "america-los-angeles";

export interface ProviderQuotaPolicy {
  providerId: "groq" | "gemini" | "nvidia-nim" | "cloudflare";
  modelId: string;
  quotaScope: "model" | "provider";
  requestsPerMinute?: number;
  requestsPerDay?: number;
  tokensPerMinute?: number;
  tokensPerDay?: number;
  neuronsPerDay?: number;
  dailyWindow: QuotaDailyWindow;
}

export interface ProviderQuotaReservationInput {
  policy: ProviderQuotaPolicy;
  idempotencyKey: string;
  estimatedTokens?: number;
  estimatedNeurons?: number;
}

export interface ProviderQuotaReservation {
  requestKey: string;
  idempotencyKey: string;
  estimatedTokens: number;
  estimatedNeurons: number;
}

export interface ProviderQuotaResponseMetadata {
  providerRequestId?: string;
  requestsResetAt?: string;
  tokensResetAt?: string;
  remainingRequests?: number;
  remainingTokens?: number;
}

interface ProviderQuotaReservationRow {
  request_key: string;
  idempotency_key: string;
  estimated_tokens: number;
  estimated_neurons: number;
}

export async function reserveProviderQuota(
  input: ProviderQuotaReservationInput,
): Promise<ProviderQuotaReservation> {
  const { policy } = input;
  const estimatedTokens = input.estimatedTokens ?? 0;
  const estimatedNeurons = input.estimatedNeurons ?? 0;
  const configuredLimits = [
    policy.requestsPerMinute,
    policy.requestsPerDay,
    policy.tokensPerMinute,
    policy.tokensPerDay,
    policy.neuronsPerDay,
  ].filter((limit): limit is number => limit !== undefined);
  if (configuredLimits.length === 0 || configuredLimits.some((limit) => !Number.isSafeInteger(limit) || limit < 1)) {
    throw new Error("Provider quota policy is missing a valid hard limit; inference is blocked.");
  }
  if (!/^[a-f0-9]{64}$/.test(input.idempotencyKey)) {
    throw new Error("A stable SHA-256 task-step idempotency key is required; inference is blocked.");
  }
  if (!Number.isSafeInteger(estimatedTokens) || estimatedTokens < 0 ||
      !Number.isSafeInteger(estimatedNeurons) || estimatedNeurons < 0 ||
      (estimatedTokens === 0 && estimatedNeurons === 0)) {
    throw new Error("Provider quota estimate is invalid; inference is blocked.");
  }
  if (policy.tokensPerMinute !== undefined && estimatedTokens > policy.tokensPerMinute) {
    throw new Error("Provider request exceeds the configured per-minute token budget.");
  }
  if (policy.neuronsPerDay !== undefined && estimatedNeurons > policy.neuronsPerDay) {
    throw new Error("Provider request exceeds the configured daily Neuron budget.");
  }

  const result = await withDatabaseTransaction((client) => client.query(
    `SELECT request_key, idempotency_key, estimated_tokens, estimated_neurons
     FROM app.reserve_provider_quota(
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
     )`,
    [
      policy.providerId,
      policy.modelId,
      policy.quotaScope,
      input.idempotencyKey,
      estimatedTokens,
      estimatedNeurons,
      policy.requestsPerMinute ?? null,
      policy.requestsPerDay ?? null,
      policy.tokensPerMinute ?? null,
      policy.tokensPerDay ?? null,
      policy.neuronsPerDay ?? null,
      policy.dailyWindow,
    ],
  ));
  const row = result.rows[0] as ProviderQuotaReservationRow | undefined;
  if (!row) throw new Error("Provider quota reservation was not durably recorded; inference is blocked.");
  return {
    requestKey: row.request_key,
    idempotencyKey: row.idempotency_key,
    estimatedTokens: row.estimated_tokens,
    estimatedNeurons: row.estimated_neurons,
  };
}

export async function updateProviderQuotaReservation(
  requestKey: string,
  status: "submitted" | "response_received" | "ambiguous",
  metadata?: ProviderQuotaResponseMetadata,
): Promise<void> {
  const result = await withDatabaseTransaction((client) => client.query(
    "SELECT app.update_provider_quota_reservation($1::uuid, $2, $3, $4::timestamptz, $5::timestamptz, $6::integer, $7::integer) AS updated",
    [
      requestKey,
      status,
      metadata?.providerRequestId ?? null,
      metadata?.requestsResetAt ?? null,
      metadata?.tokensResetAt ?? null,
      metadata?.remainingRequests ?? null,
      metadata?.remainingTokens ?? null,
    ],
  ));
  const row = result.rows[0] as { updated: boolean } | undefined;
  if (row?.updated !== true) {
    throw new Error("Provider request checkpoint could not be advanced. The call remains charged; do not retry.");
  }
}
