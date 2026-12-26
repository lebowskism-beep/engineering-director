import { defineAgent, defineDynamic } from "eve";
import { resolveAgentModelSelection } from "../../lib/dynamic-model-selection.js";

export default defineAgent({
  model: defineDynamic(async (ctx) => resolveAgentModelSelection(ctx, "nvidia/nemotron-3-ultra-550b-a55b")),
  tool: false,
  description: "Independently review implementation plans and diffs for correctness, edge cases, regression risk, test quality, and release readiness.",
  defaultTools: false,
});
