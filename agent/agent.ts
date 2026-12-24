import { defineAgent, defineDynamic } from "eve";
import { MOCK_MODELS, SCRIPTED_MODEL } from "./lib/mock-model.js";
import {
  DEFAULT_AGENT_MODEL,
  isSupportedAgentModel,
} from "../src/ai/model-catalog.js";
import {
  createDirectAgentModelSelection,
  resolveAgentModelRoutingMode,
} from "./lib/direct-models.js";
import { createVerifiedLocalAgentModelSelection } from "../src/ai/local-model-provider.js";
import { createGroqAgentModelSelection } from "../src/ai/groq-model-provider.js";
import { createOpenRouterAgentModelSelection } from "../src/ai/openrouter-model-provider.js";
import { createOpenWeightAgentModelSelection } from "../src/ai/open-weight-model-provider.js";
import { hasActivePaidModelSubscription } from "../src/ai/paid-model-entitlement.js";

export default defineAgent({
  model: defineDynamic(async (ctx) => {
    if (MOCK_MODELS) {
      return {
        model: SCRIPTED_MODEL,
        modelContextWindowTokens: 1_000_000,
      };
    }
    const selectedModel = ctx.session.auth.initiator?.attributes.modelId;
    const modelId = isSupportedAgentModel(selectedModel)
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
      return createOpenRouterAgentModelSelection();
    }
    if (routingMode === "open-weight") {
      return createOpenWeightAgentModelSelection();
    }
    if (!hasActivePaidModelSubscription()) {
      throw new Error("Paid hosted models are unavailable until an active subscription is verified.");
    }
    if (routingMode === "direct") {
      return createDirectAgentModelSelection(modelId);
    }
    // The Gateway route is a metered hosted service and must be explicitly selected.
    return modelId;
  }),
  experimental: {
    workflow: {
      ...(process.env.WORKFLOW_TARGET_WORLD === "@workflow/world-postgres"
        ? { world: "@workflow/world-postgres" }
        : {}),
    },
  },
  compaction: {
    threshold: 0.75,
  },
  defaultTools: false,
});
