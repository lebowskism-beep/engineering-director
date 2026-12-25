import { DEFAULT_AGENT_MODEL, isFreeAgentModel } from "../../src/ai/model-catalog.js";
import { createDirectAgentModelSelection, resolveAgentModelRoutingMode } from "./direct-models.js";
import { createVerifiedLocalAgentModelSelection } from "../../src/ai/local-model-provider.js";
import { createGroqAgentModelSelection } from "../../src/ai/groq-model-provider.js";
import { hasActivePaidModelSubscription } from "../../src/ai/paid-model-entitlement.js";
import { MOCK_MODELS, SCRIPTED_MODEL } from "./mock-model.js";

interface AgentModelSelectionContext {
  session: {
    id?: string;
    auth: {
      initiator?: { attributes?: { modelId?: unknown } | null };
    };
  };
}

export async function resolveAgentModelSelection(ctx: AgentModelSelectionContext) {
  if (MOCK_MODELS) {
    return { model: SCRIPTED_MODEL, modelContextWindowTokens: 1_000_000 };
  }
  const selectedModel = ctx.session.auth.initiator?.attributes?.modelId;
  const modelId = isFreeAgentModel(selectedModel) ? selectedModel : DEFAULT_AGENT_MODEL;
  const routingMode = resolveAgentModelRoutingMode();
  if (routingMode === "local") return createVerifiedLocalAgentModelSelection();
  if (routingMode === "groq") {
    if (!ctx.session.id) throw new Error("Free provider routing requires a stable authenticated session ID for idempotent request checkpointing.");
    return createGroqAgentModelSelection(modelId, ctx.session.id);
  }
  if (!hasActivePaidModelSubscription()) {
    throw new Error("Paid hosted models are unavailable until an active subscription is verified.");
  }
  if (routingMode === "direct") return createDirectAgentModelSelection(modelId);
  return modelId;
}
