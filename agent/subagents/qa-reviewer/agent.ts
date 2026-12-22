import { defineAgent } from "eve";

export default defineAgent({
  model: "openai/gpt-5.4-mini",
  description: "Independently review implementation plans and diffs for correctness, edge cases, regression risk, test quality, and release readiness.",
  defaultTools: false,
});
