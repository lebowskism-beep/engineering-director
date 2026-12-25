import type { FreeAgentModelId } from "./model-catalog.js";
import {
  createFreeProviderModelSelection,
  type FreeProviderEnvironment,
  type FreeProviderModelSelection,
  type PoolModelId,
} from "./free-provider-models.js";
import {
  selectProviderPoolRoute,
  type AgentTaskTier,
  type DataClassification,
  type ProviderPoolCandidate,
  type ProviderPoolId,
} from "./provider-pool.js";
import { createGroqAgentModelSelection } from "./groq-model-provider.js";

export interface ProviderPoolEnvironment extends FreeProviderEnvironment {
  GROQ_API_KEY?: string;
  GROQ_FREE_PLAN_CONFIRMED?: string;
}

export interface ProviderPoolRuntimeRequest {
  taskStepId: string;
  tier: AgentTaskTier;
  dataClassification: DataClassification;
  isAuthorizedInternalOwner: boolean;
  singleOwnerInternalDeployment: boolean;
  requiresToolCalling: boolean;
  preferredGroqModelId?: FreeAgentModelId;
  preferredNvidiaModelId?: Extract<PoolModelId, "moonshotai/kimi-k3.1-pro" | "z-ai/glm-5.3-flash" | "nvidia/nemotron-3-ultra-550b-a55b">;
}

export interface ProviderPoolModelSelection {
  provider: ProviderPoolId;
  modelId: string;
  model: FreeProviderModelSelection["model"];
  modelContextWindowTokens: number;
  disclosure: string;
  fallbackIndex: number;
}

function processEnvironment(): ProviderPoolEnvironment {
  return {
    GROQ_API_KEY: process.env.GROQ_API_KEY,
    GROQ_FREE_PLAN_CONFIRMED: process.env.GROQ_FREE_PLAN_CONFIRMED,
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

function candidate(
  provider: ProviderPoolId,
  modelId: string,
  ready: boolean,
  supportsToolCalling: boolean,
  internalEvaluationOnly = false,
): ProviderPoolCandidate {
  return {
    provider,
    modelId,
    availability: ready ? "ready" : "unavailable",
    supportsToolCalling,
    ...(internalEvaluationOnly ? { internalEvaluationOnly: true } : {}),
  };
}

function buildCandidates(
  request: ProviderPoolRuntimeRequest,
  environment: ProviderPoolEnvironment,
): ProviderPoolCandidate[] {
  const groqReady = Boolean(environment.GROQ_API_KEY?.trim()) && environment.GROQ_FREE_PLAN_CONFIRMED === "true";
  // Gemini 3 function calling is not routed through the OpenAI-compatible adapter:
  // it cannot yet prove byte-for-byte thought-signature preservation for parallel calls.
  // Keep it disabled until a native signature-preserving adapter is integrated.
  const geminiReady = false;
  const nvidiaReady = Boolean(environment.NVIDIA_API_KEY?.trim()) && environment.NVIDIA_FREE_TRIAL_CONFIRMED === "true" &&
    environment.NVIDIA_INTERNAL_EVALUATION_ENABLED === "true" &&
    request.isAuthorizedInternalOwner && request.singleOwnerInternalDeployment;
  const cloudflareReady = environment.CLOUDFLARE_FREE_PLAN_CONFIRMED === "true" && Boolean(environment.CLOUDFLARE_API_TOKEN?.trim()) &&
    Boolean(environment.CLOUDFLARE_ACCOUNT_ID && /^[a-f0-9]{32}$/i.test(environment.CLOUDFLARE_ACCOUNT_ID));

  const groqModel = request.preferredGroqModelId ?? "qwen/qwen3.8-27b";
  const geminiModel = request.tier === "reasoning" ? "gemini-3.8-flash" : "gemini-3.5-flash-lite";
  const nvidiaModels: PoolModelId[] = request.tier === "reasoning"
    ? ["moonshotai/kimi-k3.1-pro", "nvidia/nemotron-3-ultra-550b-a55b", "z-ai/glm-5.3-flash"]
    : ["z-ai/glm-5.3-flash", "moonshotai/kimi-k3.1-pro", "nvidia/nemotron-3-ultra-550b-a55b"];
  if (request.preferredNvidiaModelId) {
    const preferred = request.preferredNvidiaModelId;
    const index = nvidiaModels.indexOf(preferred);
    if (index > 0) nvidiaModels.unshift(...nvidiaModels.splice(index, 1));
  }
  return [
    ...nvidiaModels.map((modelId) => candidate("nvidia-nim", modelId, nvidiaReady, true, true)),
    candidate("gemini", geminiModel, geminiReady, true),
    candidate("groq", groqModel, groqReady, true),
    candidate("cloudflare", "@cf/qwen/qwen3.8-27b", cloudflareReady, true),
  ];
}

/**
 * Builds the actual model from the same deterministic policy used in tests.
 * The returned provider and disclosure must be attached to the task event
 * stream/UI before generation so a fallback is never silent.
 */
export function createProviderPoolModelSelection(
  request: ProviderPoolRuntimeRequest,
  environment: ProviderPoolEnvironment = processEnvironment(),
): ProviderPoolModelSelection {
  const candidates = buildCandidates(request, environment);
  const route = selectProviderPoolRoute({
    tier: request.tier,
    dataClassification: request.dataClassification,
    isAuthorizedInternalOwner: request.isAuthorizedInternalOwner,
    singleOwnerInternalDeployment: request.singleOwnerInternalDeployment,
    requiresToolCalling: request.requiresToolCalling,
    candidates,
  });

  if (route.provider === "groq") {
    const modelId = route.modelId as FreeAgentModelId;
    const selection = createGroqAgentModelSelection(modelId, request.taskStepId, environment);
    return {
      provider: route.provider,
      modelId,
      model: selection.model,
      modelContextWindowTokens: selection.modelContextWindowTokens,
      disclosure: route.disclosure,
      fallbackIndex: route.fallbackIndex,
    };
  }

  const modelId = route.modelId as PoolModelId;
  const selection = createFreeProviderModelSelection(modelId, request.taskStepId, {
    dataClassification: request.dataClassification,
    isAuthorizedInternalOwner: request.isAuthorizedInternalOwner,
    singleOwnerInternalDeployment: request.singleOwnerInternalDeployment,
  }, environment);
  return {
    provider: selection.provider,
    modelId: selection.modelId,
    model: selection.model,
    modelContextWindowTokens: selection.modelContextWindowTokens,
    disclosure: selection.disclosure,
    fallbackIndex: route.fallbackIndex,
  };
}
