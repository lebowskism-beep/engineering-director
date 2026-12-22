import { defineAgent, defineDynamic } from "eve";
import { MOCK_MODELS, SCRIPTED_MODEL } from "./lib/mock-model.js";
import {
  DEFAULT_AGENT_MODEL,
  isSupportedAgentModel,
} from "../src/ai/model-catalog.js";

export default defineAgent({
  model: defineDynamic((ctx) => {
    if (MOCK_MODELS) {
      return {
        model: SCRIPTED_MODEL,
        modelContextWindowTokens: 1_000_000,
      };
    }
    const selectedModel = ctx.session.auth.initiator?.attributes.modelId;
    return isSupportedAgentModel(selectedModel)
      ? selectedModel
      : DEFAULT_AGENT_MODEL;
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
