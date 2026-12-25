import { isFreeAgentModel, isSupportedAgentModel } from "../../src/ai/model-catalog.js";
import { createDirectAgentModelSelection, resolveAgentModelRoutingMode } from "./direct-models.js";
import { createVerifiedLocalAgentModelSelection } from "../../src/ai/local-model-provider.js";
import { createGroqAgentModelSelection } from "../../src/ai/groq-model-provider.js";
import { createProviderPoolModelSelection } from "../../src/ai/provider-pool-runtime.js";
import type { AgentTaskTier } from "../../src/ai/provider-pool.js";
import { classifyTaskStep } from "../../src/ai/task-routing-policy.js";
import { hasActivePaidModelSubscription } from "../../src/ai/paid-model-entitlement.js";
import { MOCK_MODELS, SCRIPTED_MODEL } from "./mock-model.js";

interface AgentModelSelectionContext {
  session: {
    auth: {
      initiator?: { attributes?: { modelId?: unknown } | null } | null;
      current?: { principalId?: string | null; principalType?: string | null } | null;
    };
  };
  turn?: { id?: string; input?: unknown } | null;
}

function inferAgentTaskTier(input: unknown): AgentTaskTier {
  const text = typeof input === "string" ? input : JSON.stringify(input ?? "");
  if (/\b(architect(?:ure)?|design|security|root cause|trade.?off|deep research|audit|evaluate|compare|complex reasoning)\b/i.test(text)) {
    return "reasoning";
  }
  if (/\b(classify|categorize|extract|label|summari[sz]e|format|triage|detect)\b/i.test(text)) {
    return "small";
  }
  if (/\b(implement|build|write|create|add|fix|refactor|test|change|update|patch)\b/i.test(text)) {
    return "workhorse";
  }
  return "compact";
}

export async function resolveAgentModelSelection(
  ctx: AgentModelSelectionContext,
  preferredNvidiaModelId?: "moonshotai/kimi-k3.1-pro" | "z-ai/glm-5.3-flash" | "nvidia/nemotron-3-ultra-550b-a55b",
) {
  if (MOCK_MODELS) {
    return { model: SCRIPTED_MODEL, modelContextWindowTokens: 1_000_000 };
  }
  const selectedModel = ctx.session.auth.initiator?.attributes?.modelId;
  const preferredGroqModel = isFreeAgentModel(selectedModel) ? selectedModel : undefined;
  const routingMode = resolveAgentModelRoutingMode();
  if (routingMode === "local") return createVerifiedLocalAgentModelSelection();
  if (routingMode === "pool") {
    const turnId = ctx.turn?.id;
    if (typeof turnId !== "string" || turnId.length < 8 || turnId.length > 200) {
      throw new Error("Provider pool routing requires the durable Eve turn ID for request idempotency.");
    }
    const currentCaller = ctx.session.auth.current;
    const ownerPrincipalId = process.env.ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID;
    const singleOwnerInternalDeployment = process.env.ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT === "true";
    const isAuthorizedInternalOwner = currentCaller?.principalType === "user" &&
      typeof ownerPrincipalId === "string" && ownerPrincipalId.length > 0 &&
      currentCaller.principalId === ownerPrincipalId;
    if (process.env.VERCEL_ENV === "production" || !singleOwnerInternalDeployment || !isAuthorizedInternalOwner) {
      throw new Error("Free provider routing is restricted to the authenticated single-owner internal Preview deployment; public multi-user and Production use are blocked.");
    }
    const configuredDataClass = process.env.ENGINEERING_PROVIDER_DATA_CLASSIFICATION;
    const taskStep = classifyTaskStep(ctx.turn?.input, turnId);
    taskStep.dataClass = configuredDataClass === "public-synthetic" || configuredDataClass === "private-code"
      ? configuredDataClass
      : "sensitive";
    const dataClassification = taskStep.dataClass === "sensitive" ? "sensitive" : "non-sensitive";
    const selection = createProviderPoolModelSelection({
      taskStepId: turnId,
      taskStep,
      tier: preferredNvidiaModelId ? "reasoning" : inferAgentTaskTier(ctx.turn?.input),
      dataClassification,
      isAuthorizedInternalOwner,
      singleOwnerInternalDeployment,
      requiresToolCalling: taskStep.requirements.toolCalling,
      preferredGroqModelId: preferredGroqModel,
      ...(preferredNvidiaModelId ? { preferredNvidiaModelId } : {}),
    });
    return {
      model: selection.model,
      modelContextWindowTokens: selection.modelContextWindowTokens,
    };
  }
  if (routingMode === "groq") {
    if (!preferredGroqModel) throw new Error("Groq routing requires an explicit model selection; no model is the default.");
    const taskStepId = ctx.turn?.id;
    if (typeof taskStepId !== "string" || taskStepId.length < 8 || taskStepId.length > 200) {
      throw new Error("Free provider routing requires the durable Eve turn ID for idempotent request checkpointing.");
    }
    const currentCaller = ctx.session.auth.current;
    const ownerPrincipalId = process.env.ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID;
    if (
      process.env.VERCEL_ENV === "production" ||
      process.env.ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT !== "true" ||
      currentCaller?.principalType !== "user" ||
      typeof ownerPrincipalId !== "string" ||
      ownerPrincipalId.length === 0 ||
      currentCaller.principalId !== ownerPrincipalId
    ) {
      throw new Error("Free Groq routing is restricted to the authenticated single-owner internal Preview deployment; public multi-user and Production use are blocked.");
    }
    return createGroqAgentModelSelection(preferredGroqModel, taskStepId);
  }
  if (!hasActivePaidModelSubscription()) {
    throw new Error("Paid hosted models are unavailable until an active subscription is verified.");
  }
  if (routingMode === "direct") {
    if (!isSupportedAgentModel(selectedModel)) throw new Error("Direct routing requires an explicit reviewed model selection; no model is the default.");
    return createDirectAgentModelSelection(selectedModel);
  }
  if (!isSupportedAgentModel(selectedModel)) throw new Error("Gateway routing requires an explicit reviewed model selection; no model is the default.");
  return selectedModel;
}
