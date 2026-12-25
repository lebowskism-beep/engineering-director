import { randomUUID } from "node:crypto";
import { withDatabaseTransaction } from "../db/transaction.js";

export type QuotaDailyWindow = "rolling-24h" | "utc-calendar-day" | "america-los-angeles";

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
      !Number.isSafeInteger(estimatedNeurons) || estimatedNeurons < 0) {
    throw new Error("Provider quota estimate is invalid; inference is blocked.");
  }
  if (policy.tokensPerMinute !== undefined && estimatedTokens > policy.tokensPerMinute) {
    throw new Error("Provider request exceeds the configured per-minute token budget.");
  }
  if (policy.neuronsPerDay !== undefined && estimatedNeurons > policy.neuronsPerDay) {
    throw new Error("Provider request exceeds the configured daily Neuron budget.");
  }

  const requestKey = randomUUID();
  await withDatabaseTransaction(async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`engineering-director:provider-quota:${policy.providerId}:${policy.quotaScope === "model" ? policy.modelId : "provider-account"}`],
    );
    const duplicate = await client.query(
      `SELECT status FROM app.provider_quota_reservations
       WHERE provider_id = $1 AND model_id = $2 AND idempotency_key = $3
       LIMIT 1`,
      [policy.providerId, policy.modelId, input.idempotencyKey],
    );
    if (duplicate.rows.length > 0) {
      throw new Error("This task-step request was already reserved or attempted. Do not retry an ambiguous provider call; resume from its durable checkpoint.");
    }

    const dailyWindowSql = policy.dailyWindow === "utc-calendar-day"
      ? "date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"
      : policy.dailyWindow === "america-los-angeles"
        ? "date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles'"
        : "now() - interval '24 hours'";
    const usageResult = await client.query(
      `SELECT
         count(*) FILTER (WHERE reserved_at >= now() - interval '1 minute')::integer AS rpm,
         count(*)::integer AS rpd,
         coalesce(sum(estimated_tokens) FILTER (WHERE reserved_at >= now() - interval '1 minute'), 0)::integer AS tpm,
         coalesce(sum(estimated_tokens), 0)::integer AS tpd,
         coalesce(sum(estimated_neurons), 0)::integer AS npd
       FROM app.provider_quota_reservations
       WHERE provider_id = $1 AND ($2::text IS NULL OR model_id = $2)
         AND reserved_at >= ${dailyWindowSql}`,
      [policy.providerId, policy.quotaScope === "model" ? policy.modelId : null],
    );
    const usage = usageResult.rows[0] as { rpm: number; rpd: number; tpm: number; tpd: number; npd: number } | undefined;
    if (!usage) throw new Error("Provider quota usage could not be verified; inference is blocked.");
    if (
      (policy.requestsPerMinute !== undefined && usage.rpm >= policy.requestsPerMinute) ||
      (policy.requestsPerDay !== undefined && usage.rpd >= policy.requestsPerDay) ||
      (policy.tokensPerMinute !== undefined && usage.tpm + estimatedTokens > policy.tokensPerMinute) ||
      (policy.tokensPerDay !== undefined && usage.tpd + estimatedTokens > policy.tokensPerDay) ||
      (policy.neuronsPerDay !== undefined && usage.npd + estimatedNeurons > policy.neuronsPerDay)
    ) {
      throw new Error(`${policy.providerId} free quota is exhausted or insufficient. No paid fallback is configured.`);
    }
    await client.query(
      `INSERT INTO app.provider_quota_reservations
       (id, provider_id, model_id, idempotency_key, estimated_tokens, estimated_neurons, status)
       VALUES ($1::uuid, $2, $3, $4, $5, $6, 'reserved')`,
      [requestKey, policy.providerId, policy.modelId, input.idempotencyKey, estimatedTokens, estimatedNeurons],
    );
  });
  return { requestKey, idempotencyKey: input.idempotencyKey, estimatedTokens, estimatedNeurons };
}

export async function updateProviderQuotaReservation(
  requestKey: string,
  status: "submitted" | "response_received" | "ambiguous",
  providerRequestId?: string,
): Promise<void> {
  const result = await withDatabaseTransaction(async (client) => client.query(
    `UPDATE app.provider_quota_reservations
     SET status = $2,
         provider_request_id = coalesce($3, provider_request_id),
         updated_at = now()
     WHERE id = $1::uuid AND status IN ('reserved', 'submitted')
     RETURNING id`,
    [requestKey, status, providerRequestId ?? null],
  ));
  if (result.rows.length !== 1) {
    throw new Error("Provider request checkpoint could not be advanced. The call remains charged; do not retry.");
  }
}
