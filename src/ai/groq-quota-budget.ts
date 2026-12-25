import { randomUUID } from "node:crypto";
import { withDatabaseTransaction } from "../db/transaction.js";
import type { FreeAgentModelId } from "./model-catalog.js";

export interface GroqQuotaReservationInput {
  modelId: FreeAgentModelId;
  estimatedTokens: number;
}

export interface GroqQuotaReservation {
  requestKey: string;
  estimatedTokens: number;
}

const REQUESTS_PER_MINUTE = 10;
const REQUESTS_PER_DAY = 100;
const TOKENS_PER_MINUTE = 8_000;
const TOKENS_PER_DAY = 200_000;

/**
 * Atomically checkpoints a provider request before network I/O.
 * The organization-wide advisory transaction lock serializes reservations
 * across app instances. Reservations are intentionally not refunded after an
 * uncertain provider/network outcome, preventing retries from bypassing limits.
 */
export async function reserveGroqQuota(
  input: GroqQuotaReservationInput,
): Promise<GroqQuotaReservation> {
  if (!Number.isInteger(input.estimatedTokens) || input.estimatedTokens < 1 || input.estimatedTokens > TOKENS_PER_MINUTE) {
    throw new Error("Groq request exceeds the safe per-minute token budget.");
  }
  const requestKey = randomUUID();
  await withDatabaseTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('engineering-director:groq-free-org-budget', 0))");
    await client.query("DELETE FROM app.groq_quota_reservations WHERE reserved_at < now() - interval '7 days'");
    const result = await client.query(
      `SELECT
         count(*) FILTER (WHERE reserved_at >= now() - interval '1 minute')::integer AS rpm,
         count(*)::integer AS rpd,
         coalesce(sum(estimated_tokens) FILTER (WHERE reserved_at >= now() - interval '1 minute'), 0)::integer AS tpm,
         coalesce(sum(estimated_tokens), 0)::integer AS tpd
       FROM app.groq_quota_reservations
       WHERE model_id = $1
         AND reserved_at >= now() - interval '24 hours'`,
      , [input.modelId],
    );
    const usage = result.rows[0] as { rpm: number; rpd: number; tpm: number; tpd: number } | undefined;
    if (!usage) throw new Error("Groq quota usage could not be verified; inference is blocked.");
    if (
      usage.rpm >= REQUESTS_PER_MINUTE ||
      usage.rpd >= REQUESTS_PER_DAY ||
      usage.tpm + input.estimatedTokens > TOKENS_PER_MINUTE ||
      usage.tpd + input.estimatedTokens > TOKENS_PER_DAY
    ) {
      throw new Error("Groq free-plan quota budget is exhausted or insufficient; inference is blocked. No paid fallback is configured.");
    }
    await client.query(
      `INSERT INTO app.groq_quota_reservations (id, request_key, model_id, estimated_tokens)
       VALUES ($1::uuid, $2::uuid, $3, $4)`,
      [randomUUID(), requestKey, input.modelId, input.estimatedTokens],
    );
  });
  return { requestKey, estimatedTokens: input.estimatedTokens };
}
