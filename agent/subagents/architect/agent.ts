import { defineAgent } from "eve";
import { createDynamicAgentModelSelection } from "../../lib/dynamic-model-selection.js";

export default defineAgent({
  model: createDynamicAgentModelSelection(),
  tool: false,
  description: "Review project architecture, module boundaries, interfaces, dependencies, migration risks, and maintainability. Return concrete findings and alternatives.",
  defaultTools: false,
});
