import {
  DEFAULT_AGENT_MODEL,
  NEMOTRON_AGENT_MODEL_ID,
  isFreeAgentModel,
} from "../../src/ai/model-catalog.js";
import {
  createDirectAgentModelSelection,
  resolveAgentModelRoutingMode,
} from "./direct-models.js";
import { createVerifiedLocalAgentModelSelection } from "../../src/ai/local-model-provider.js";
import { createGroqAgentModelSelection } from "../../src/ai/groq-model-provider.js";
import { createNemotronAgentModelSelection } from "../../src/ai/nemotron-model-provider.js";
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
    return modelId === NEMOTRON_AGENT_MODEL_ID
      ? createNemotronAgentModelSelection()
      : createGroqAgentModelSelection();
  }

  // Metered hosted routes remain blocked until trusted subscription
  // verification is implemented. No provider fallback is permitted.
  if (!hasActivePaidModelSubscription()) {
    throw new Error("Paid hosted models are unavailable until an active subscription is verified.");
  }

  if (routingMode === "direct") {
    return createDirectAgentModelSelection(modelId);
  }
  // The Gateway route is metered and must be explicitly selected.
  return modelId;
}
