import type { FreeAgentModelId } from "./model-catalog.js";
import {
  createFreeProviderModelSelection,
  type FreeProviderEnvironment,
  type FreeProviderModelSelection,
  type PoolModelId,
} from "./free-provider-models.js";
import type { DataClassification, ProviderPoolCandidate, ProviderPoolId } from "./provider-pool.js";
import {
  selectTaskModel,
  VERIFIED_CODING_BENCHMARKS,
  type TaskStepSpec,
  type TaskRoutingCandidate,
} from "./task-routing-policy.js";
import { createGroqAgentModelSelection } from "./groq-model-provider.js";

export interface ProviderPoolEnvironment extends FreeProviderEnvironment {
  GROQ_API_KEY?: string;
  GROQ_FREE_PLAN_CONFIRMED?: string;
}

export interface ProviderPoolRuntimeRequest {
  taskStepId: string;
  taskStep: TaskStepSpec;
  tier: "reasoning" | "workhorse" | "compact" | "small";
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
  routingScore: ReturnType<typeof selectTaskModel>["score"];
  routingLedger: ReturnType<typeof selectTaskModel>["ledger"];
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

function modelFamily(modelId: string, provider: ProviderPoolId): string {
  if (modelId.startsWith("moonshotai/")) return "moonshot";
  if (modelId.startsWith("z-ai/")) return "zai";
  if (modelId.startsWith("nvidia/")) return "nvidia";
  if (modelId.startsWith("gemini-")) return "google";
  if (modelId.includes("qwen")) return "qwen";
  return provider;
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
  const policyCandidates: TaskRoutingCandidate[] = candidates.map((item) => ({
    provider: item.provider,
    modelId: item.modelId,
    family: modelFamily(item.modelId, item.provider),
    freeAndAttested: item.availability === "ready",
    // No provider is permitted to receive sensitive inputs until exact free-tier
    // data-use terms have been reviewed and admitted into this allowlist.
    allowedDataClasses: item.provider === "cloudflare"
      ? (["public-synthetic", "private-code"] as const)
      : (["public-synthetic"] as const),
    supportsToolCalling: item.supportsToolCalling === true,
    supportsStructuredOutput: true,
    supportsStreaming: true,
    contextWindowTokens: item.provider === "groq" ? 131_072 :
      item.provider === "cloudflare" ? 262_144 :
      item.provider === "gemini" ? 16_000 : 32_000,
    // No successful or failed model-run history is recorded yet. Unknown health is not healthy.\n    recentFailureRate: undefined,
    // Self-caps do not prove current headroom. Until a live quota snapshot is
    // supplied by the ledger, this candidate is intentionally ineligible.
    quota: undefined,
    benchmark: VERIFIED_CODING_BENCHMARKS.find((entry) => entry.modelId === item.modelId),
    latencyScore: 0,
  }));
  const decision = selectTaskModel({ step: request.taskStep, candidates: policyCandidates });
  console.info("engineering_director.model_routing_decision", {
    ...decision.ledger,
    status: decision.status,
    selectedModel: decision.selected?.modelId,
    score: decision.score,
    ranked: decision.ranked,
    exclusions: decision.exclusions,
  });
  if (decision.status !== "selected" || !decision.selected) {
    const reasons = decision.exclusions.map((entry) => `${entry.modelId}: ${entry.reasons.join(",")}`).join("; ");
    throw new Error(`No benchmark-admitted model is currently eligible for this task step. Checkpoint ${request.taskStep.checkpointId} is preserved; no provider call was made. ${reasons}`);
  }
  const route = {
    provider: decision.selected.provider as ProviderPoolId,
    modelId: decision.selected.modelId,
    disclosure: decision.selected.provider === "nvidia-nim"
      ? "NVIDIA NIM free trial: internal evaluation only; only synthetic/public data is eligible."
      : decision.selected.provider === "cloudflare"
        ? "Cloudflare Workers AI Free: account-wide allocation; only admitted data classes are eligible."
        : decision.selected.provider === "groq"
          ? "Groq Free: per-model quotas; only admitted data classes are eligible."
          : "Gemini Free: only admitted data classes and signature-safe tool calls are eligible.",
    fallbackIndex: 0,
  };

  if (route.provider === "groq") {
    const modelId = route.modelId as FreeAgentModelId;
    const selection = createGroqAgentModelSelection(modelId, request.taskStepId, environment, globalThis.fetch, undefined, undefined, request.tier);
    return {
      provider: route.provider,
      modelId,
      model: selection.model,
      modelContextWindowTokens: selection.modelContextWindowTokens,
      disclosure: route.disclosure,
      fallbackIndex: route.fallbackIndex,
      routingScore: decision.score,
      routingLedger: decision.ledger,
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
    routingScore: decision.score,
    routingLedger: decision.ledger,
  };
}
