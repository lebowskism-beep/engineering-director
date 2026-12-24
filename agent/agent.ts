import { defineAgent } from "eve";
import { createDynamicAgentModelSelection } from "./lib/dynamic-model-selection.js";

export default defineAgent({
  model: createDynamicAgentModelSelection(),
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
