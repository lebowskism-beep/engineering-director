import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createProviderQuotaFetch } from "./provider-quota-fetch.js";
import type { DataClassification, ProviderPoolId } from "./provider-pool.js";
import type { ProviderQuotaPolicy } from "./provider-quota-ledger.js";

export type PoolModelId =
  | "gemini-3.5-flash-lite"
  | "gemini-3.8-flash"
  | "moonshotai/kimi-k3.1-pro"
  | "z-ai/glm-5.3-flash"
  | "nvidia/nemotron-3-ultra-550b-a55b"
  | "@cf/qwen/qwen3.8-27b";

export interface FreeProviderEnvironment {
  GEMINI_API_KEY?: string;
  GEMINI_FREE_TIER_CONFIRMED?: string;
  GEMINI_FLASH_LITE_RPD_CAP?: string;
  GEMINI_FLASH_LITE_RPM_CAP?: string;
  GEMINI_FLASH_LITE_TPM_CAP?: string;
  GEMINI_FLASH_RPD_CAP?: string;
  GEMINI_FLASH_RPM_CAP?: string;
  GEMINI_FLASH_TPM_CAP?: string;
  NVIDIA_NIM_REQUESTS_PER_MINUTE_CAP?: string;
  NVIDIA_NIM_REQUESTS_PER_DAY_CAP?: string;
  NVIDIA_API_KEY?: string;
  NVIDIA_FREE_TRIAL_CONFIRMED?: string;
  NVIDIA_INTERNAL_EVALUATION_ENABLED?: string;
  CLOUDFLARE_FREE_PLAN_CONFIRMED?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
}

export interface FreeProviderAccessPolicy {
  dataClassification: DataClassification;
  isAuthorizedInternalOwner: boolean;
  singleOwnerInternalDeployment: boolean;
}

export interface FreeProviderModelSelection {
  provider: ProviderPoolId;
  modelId: PoolModelId;
  model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  modelContextWindowTokens: number;
  disclosure: string;
}

const DISCLOSURES: Record<Exclude<ProviderPoolId, "groq">, string> = {
  gemini: "Google Gemini free tier: prompts and responses may be used to improve Google products. Sensitive source code, credentials, and confidential data are blocked by policy.",
  "nvidia-nim": "NVIDIA NIM API trial: internal testing/evaluation only, never production. NVIDIA API Trial Terms prohibit confidential, controlled, or sensitive inputs; confidential code is blocked by policy.",
  cloudflare: "Cloudflare Workers AI free allocation: 10,000 Neurons/day, reset at 00:00 UTC. Requests fail at the free allocation ceiling; no paid overage or fallback.",
};

function readPositiveLimit(value: string | undefined, name: string, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${name} must be set to the operator-approved positive self-cap (maximum ${maximum}); inference is blocked.`);
  }
  return parsed;
}

function validateApiKey(value: string | undefined, name: string): string {
  const key = value?.trim();
  if (!key || key.length > 512 || /[\r\n]/.test(key)) {
    throw new Error(`${name} must be configured as a server-side secret.`);
  }
  return key;
}

function createSelection(input: {
  provider: Exclude<ProviderPoolId, "groq">;
  modelId: PoolModelId;
  baseURL: string;
  apiKey: string;
  taskStepId: string;
  policy: ProviderQuotaPolicy;
  maxOutputTokens: number;
  contextTokens: number;
  estimateNeurons?: (inputTokens: number, outputTokens: number) => number;
  disclosure: string;
}): FreeProviderModelSelection {
  const provider = createOpenAICompatible({
    name: input.provider,
    baseURL: input.baseURL,
    apiKey: input.apiKey,
    includeUsage: true,
    fetch: createProviderQuotaFetch({
      policy: input.policy,
      taskStepId: input.taskStepId,
      expectedModelId: input.modelId,
      maxOutputTokens: input.maxOutputTokens,
      estimateNeurons: input.estimateNeurons,
    }),
  });
  return {
    provider: input.provider,
    modelId: input.modelId,
    model: provider(input.modelId),
    modelContextWindowTokens: input.contextTokens,
    disclosure: input.disclosure,
  };
}

/**
 * Direct, first-party, zero-cost provider adapters. All use the common
 * checkpointed transport. Gemini and NVIDIA are blocked for sensitive data;
 * NVIDIA is additionally restricted to the authenticated single owner and
 * internal evaluation mode. Quotas are self-caps, not provider guarantees.
 */
function processEnvironment(): FreeProviderEnvironment {
  return {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_FREE_TIER_CONFIRMED: process.env.GEMINI_FREE_TIER_CONFIRMED,
    GEMINI_FLASH_LITE_RPD_CAP: process.env.GEMINI_FLASH_LITE_RPD_CAP,
    GEMINI_FLASH_LITE_RPM_CAP: process.env.GEMINI_FLASH_LITE_RPM_CAP,
    GEMINI_FLASH_LITE_TPM_CAP: process.env.GEMINI_FLASH_LITE_TPM_CAP,
    GEMINI_FLASH_RPD_CAP: process.env.GEMINI_FLASH_RPD_CAP,
    GEMINI_FLASH_RPM_CAP: process.env.GEMINI_FLASH_RPM_CAP,
    GEMINI_FLASH_TPM_CAP: process.env.GEMINI_FLASH_TPM_CAP,
    NVIDIA_NIM_REQUESTS_PER_MINUTE_CAP: process.env.NVIDIA_NIM_REQUESTS_PER_MINUTE_CAP,
    NVIDIA_NIM_REQUESTS_PER_DAY_CAP: process.env.NVIDIA_NIM_REQUESTS_PER_DAY_CAP,
    NVIDIA_API_KEY: process.env.NVIDIA_API_KEY,
    NVIDIA_FREE_TRIAL_CONFIRMED: process.env.NVIDIA_FREE_TRIAL_CONFIRMED,
    NVIDIA_INTERNAL_EVALUATION_ENABLED: process.env.NVIDIA_INTERNAL_EVALUATION_ENABLED,
    CLOUDFLARE_FREE_PLAN_CONFIRMED: process.env.CLOUDFLARE_FREE_PLAN_CONFIRMED,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
  };
}

export function createFreeProviderModelSelection(
  modelId: PoolModelId,
  taskStepId: string,
  access: FreeProviderAccessPolicy,
  environment: FreeProviderEnvironment = processEnvironment(),
): FreeProviderModelSelection {
  if (!taskStepId || taskStepId.length < 8 || taskStepId.length > 200) {
    throw new Error("Free provider routing requires a durable workflow task-step ID.");
  }
  const isNvidiaNimModel = modelId === "moonshotai/kimi-k3.1-pro" || modelId === "z-ai/glm-5.3-flash" || modelId === "nvidia/nemotron-3-ultra-550b-a55b";
  if ((modelId.startsWith("gemini-") || isNvidiaNimModel) && access.dataClassification === "sensitive") {
    throw new Error("This provider's free-tier data terms prohibit confidential inputs; choose a provider approved for sensitive data.");
  }

  if (modelId === "gemini-3.5-flash-lite" || modelId === "gemini-3.8-flash") {
    if (environment.GEMINI_FREE_TIER_CONFIRMED !== "true") throw new Error("Confirm this Google AI Studio project is on the free tier before enabling Gemini; no paid billing is permitted.");
    const flashLite = modelId === "gemini-3.5-flash-lite";
    const prefix = flashLite ? "GEMINI_FLASH_LITE" : "GEMINI_FLASH";
    const rpd = readPositiveLimit(
      flashLite ? environment.GEMINI_FLASH_LITE_RPD_CAP : environment.GEMINI_FLASH_RPD_CAP,
      `${prefix}_RPD_CAP`,
      flashLite ? 500 : 20,
    );
    const rpm = readPositiveLimit(
      flashLite ? environment.GEMINI_FLASH_LITE_RPM_CAP : environment.GEMINI_FLASH_RPM_CAP,
      `${prefix}_RPM_CAP`,
      100,
    );
    const tpm = readPositiveLimit(
      flashLite ? environment.GEMINI_FLASH_LITE_TPM_CAP : environment.GEMINI_FLASH_TPM_CAP,
      `${prefix}_TPM_CAP`,
      250_000,
    );
    return createSelection({
      provider: "gemini",
      modelId,
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      apiKey: validateApiKey(environment.GEMINI_API_KEY, "GEMINI_API_KEY"),
      taskStepId,
      policy: {
        providerId: "gemini",
        modelId,
        quotaScope: "model",
        requestsPerMinute: rpm,
        requestsPerDay: rpd,
        tokensPerMinute: tpm,
        dailyWindow: "america-los-angeles",
      },
      maxOutputTokens: flashLite ? 1_024 : 2_048,
      contextTokens: 16_000,
      disclosure: DISCLOSURES.gemini,
    });
  }

  if (modelId === "moonshotai/kimi-k3.1-pro" || modelId === "z-ai/glm-5.3-flash" || modelId === "nvidia/nemotron-3-ultra-550b-a55b") {
    if (environment.NVIDIA_FREE_TRIAL_CONFIRMED !== "true" || !access.isAuthorizedInternalOwner || !access.singleOwnerInternalDeployment ||
        environment.NVIDIA_INTERNAL_EVALUATION_ENABLED !== "true") {
      throw new Error("NVIDIA's free NIM endpoint is restricted to explicitly enabled single-owner internal evaluation.");
    }
    return createSelection({
      provider: "nvidia-nim",
      modelId,
      baseURL: "https://integrate.api.nvidia.com/v1",
      apiKey: validateApiKey(environment.NVIDIA_API_KEY, "NVIDIA_API_KEY"),
      taskStepId,
      policy: {
        providerId: "nvidia-nim",
        modelId,
        quotaScope: "provider",
        requestsPerMinute: readPositiveLimit(environment.NVIDIA_NIM_REQUESTS_PER_MINUTE_CAP ?? "40", "NVIDIA_NIM_REQUESTS_PER_MINUTE_CAP", 40),
        requestsPerDay: readPositiveLimit(environment.NVIDIA_NIM_REQUESTS_PER_DAY_CAP ?? "400", "NVIDIA_NIM_REQUESTS_PER_DAY_CAP", 400),
        dailyWindow: "rolling-24h",
      },
      maxOutputTokens: modelId === "moonshotai/kimi-k3.1-pro" ? 4_096 : 2_048,
      contextTokens: 32_000,
      disclosure: DISCLOSURES["nvidia-nim"],
    });
  }

  if (environment.CLOUDFLARE_FREE_PLAN_CONFIRMED !== "true") throw new Error("Confirm this Cloudflare account is on Workers Free before enabling Workers AI; paid overage is not permitted.");
  const accountId = environment.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!accountId || !/^[a-f0-9]{32}$/i.test(accountId)) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID must be a valid server-side account ID.");
  }
  return createSelection({
    provider: "cloudflare",
    modelId,
    baseURL: `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`,
    apiKey: validateApiKey(environment.CLOUDFLARE_API_TOKEN, "CLOUDFLARE_API_TOKEN"),
    taskStepId,
    policy: {
      providerId: "cloudflare",
      modelId,
      quotaScope: "provider",
      neuronsPerDay: 10_000,
      dailyWindow: "utc-calendar-day",
    },
    maxOutputTokens: 1_024,
    contextTokens: 262_144,
    // Qwen 3.8's published token prices map to roughly 40,910 input and 290,910
    // output Neurons per million. Reserve above those rates (45k/300k) to stay
    // conservative; the account-wide daily cap is shared across Cloudflare models.
    estimateNeurons: (inputTokens, outputTokens) =>
      Math.ceil(inputTokens * 45_000 / 1_000_000 + outputTokens * 300_000 / 1_000_000),
    disclosure: DISCLOSURES.cloudflare,
  });
}
