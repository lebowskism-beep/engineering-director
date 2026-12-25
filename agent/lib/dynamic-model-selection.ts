import { DEFAULT_AGENT_MODEL, isFreeAgentModel } from "../../src/ai/model-catalog.js";
import { createDirectAgentModelSelection, resolveAgentModelRoutingMode } from "./direct-models.js";
import { createVerifiedLocalAgentModelSelection } from "../../src/ai/local-model-provider.js";
import { hasActivePaidModelSubscription } from "../../src/ai/paid-model-entitlement.js";
import { MOCK_MODELS, SCRIPTED_MODEL } from "./mock-model.js";

interface AgentModelSelectionContext {
  session: {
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
    throw new Error("Groq inference is paused until durable free-plan quota reservations are installed. Catalog limits are informational only; unbudgeted calls are blocked.");
  }
  if (!hasActivePaidModelSubscription()) {
    throw new Error("Paid hosted models are unavailable until an active subscription is verified.");
  }
  if (routingMode === "direct") return createDirectAgentModelSelection(modelId);
  return modelId;
}
