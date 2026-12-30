import { defineAgent, defineDynamic } from "eve";
import { resolveAgentModelSelection } from "../../lib/dynamic-model-selection.js";

export default defineAgent({
  model: defineDynamic(async (ctx) => resolveAgentModelSelection(ctx, "moonshotai/kimi-k3.1-pro")),
  tool: false,
  description: "Review project architecture, module boundaries, interfaces, dependencies, migration risks, and maintainability. Return concrete findings and alternatives.",
  defaultTools: false,
});
