import { defineAgent, defineDynamic } from "eve";
import { MOCK_MODELS, SCRIPTED_MODEL } from "./lib/mock-model.js";
import {
  DEFAULT_AGENT_MODEL,
  isSupportedAgentModel,
} from "../src/ai/model-catalog.js";
import {
  createDirectAgentModelSelection,
  isDirectModelRoutingEnabled,
} from "./lib/direct-models.js";

export default defineAgent({
  model: defineDynamic((ctx) => {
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
    return isDirectModelRoutingEnabled()
      ? createDirectAgentModelSelection(modelId)
      : modelId;
  }),
  experimental: {
    workflow: {
      ...(process.env.WORKFLOW_TARGET_WORLD === "@workflow/world-postgres"
        ? { world: "@workflow/world-postgres" }
        : {}),
    },
  },
  defaultTools: false,
});
