import {
  DEFAULT_AGENT_MODEL,
  isFreeAgentModel,
} from "../../src/ai/model-catalog.js";
import {
  createDirectAgentModelSelection,
  resolveAgentModelRoutingMode,
} from "./direct-models.js";
import { createVerifiedLocalAgentModelSelection } from "../../src/ai/local-model-provider.js";
import { createGroqAgentModelSelection } from "../../src/ai/groq-model-provider.js";
import { createOpenRouterAgentModelSelection } from "../../src/ai/openrouter-model-provider.js";
import { createOpenWeightAgentModelSelection } from "../../src/ai/open-weight-model-provider.js";
import { hasActivePaidModelSubscription } from "../../src/ai/paid-model-entitlement.js";
import { MOCK_MODELS, SCRIPTED_MODEL } from "./mock-model.js";

interface AgentModelSelectionContext {
  session: {
    auth: {
      initiator?: {
        attributes?: {
          modelId?: unknown;
        };
      } | null;
    };
  };
}

/**
 * Shared policy resolver. Each agent wraps this function in defineDynamic
 * at its own model property so Eve can infer the correct model-context type.
 */
export async function resolveAgentModelSelection(ctx: AgentModelSelectionContext) {
  if (MOCK_MODELS) {
    return {
      model: SCRIPTED_MODEL,
      modelContextWindowTokens: 1_000_000,
    };
  }

  const selectedModel = ctx.session.auth.initiator?.attributes?.modelId;
  const modelId = isFreeAgentModel(selectedModel)
    ? selectedModel
    : DEFAULT_AGENT_MODEL;
  const routingMode = resolveAgentModelRoutingMode();

  if (routingMode === "local") {
    return createVerifiedLocalAgentModelSelection();
  }
  if (routingMode === "groq") {
    return createGroqAgentModelSelection();
  }
  if (routingMode === "openrouter") {
    return createOpenRouterAgentModelSelection(undefined, undefined, modelId);
  }

  // Paid routes are blocked centrally. In particular, the operator feature
  // flag on the hosted open-weight provider must never bypass user entitlement.
  if (!hasActivePaidModelSubscription()) {
    throw new Error("Paid hosted models are unavailable until an active subscription is verified.");
  }

  if (routingMode === "open-weight") {
    return createOpenWeightAgentModelSelection();
  }
  if (routingMode === "direct") {
    return createDirectAgentModelSelection(modelId);
  }
  // The Gateway route is metered and must be explicitly selected.
  return modelId;
}
