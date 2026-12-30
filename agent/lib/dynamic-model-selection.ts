import { isFreeAgentModel } from "../../src/ai/model-catalog.js";
import { resolveAgentModelRoutingMode } from "./direct-models.js";
import { createVerifiedLocalAgentModelSelection } from "../../src/ai/local-model-provider.js";
import { createProviderPoolModelSelection } from "../../src/ai/provider-pool-runtime.js";
import type { AgentTaskTier } from "../../src/ai/provider-pool.js";
import { classifyTaskStep } from "../../src/ai/task-routing-policy.js";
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

export function inferAgentTaskTier(input: unknown): AgentTaskTier {
  const text = (typeof input === "string" ? input : JSON.stringify(input ?? "")).slice(0, 32_000);
  if (/\b(what is|who is|when is|where is|why is|quick question|list briefly)\b/i.test(text)) return "small";
  const taskType = classifyTaskStep(text, "tier-classifier-checkpoint").taskType;
  // Research, planning, evaluation and debugging benefit from deliberate reasoning.
  if (["plan-architect", "research", "analysis", "planning", "debug", "review-adversarial"].includes(taskType) ||
      /\b(security|threat model|prove|formal|mathematical|complex reasoning|multi.?step)\b/i.test(text)) {
    return "reasoning";
  }
  if (["implement", "test-write"].includes(taskType)) return "workhorse";
  if (["summarize-compact", "classify-route"].includes(taskType)) return "small";
  // Conversation, creative work and learning use the compact tier unless complexity above overrides.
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
    // User prompt text and a global environment flag cannot downgrade privacy.
    // Until a trusted per-step classifier supplies a lower class, default to sensitive.
    const taskStep = classifyTaskStep(ctx.turn?.input, turnId);
    const dataClassification = "sensitive";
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
    throw new Error("Direct Groq routing bypasses per-step benchmark, privacy, and quota policy. Use policy-controlled pool routing; no model is selected by default.");
  }
  if (routingMode === "direct" || routingMode === "gateway") {
    throw new Error("Metered hosted inference is disabled by the $0 policy. No paid fallback is permitted.");
  }
  throw new Error("No model routing mode is configured. Select an explicitly verified route; no default model is available.");
}
