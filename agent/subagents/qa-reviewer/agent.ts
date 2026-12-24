import { defineAgent } from "eve";
import { createDynamicAgentModelSelection } from "../../lib/dynamic-model-selection.js";

export default defineAgent({
  model: createDynamicAgentModelSelection(),
  tool: false,
  description: "Independently review implementation plans and diffs for correctness, edge cases, regression risk, test quality, and release readiness.",
  defaultTools: false,
});
