import { defineAgent, defineDynamic } from "eve";
import { resolveAgentModelSelection } from "./lib/dynamic-model-selection.js";

export default defineAgent({
  model: defineDynamic(async (ctx) => resolveAgentModelSelection(ctx)),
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
