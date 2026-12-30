import { defineAgent } from "eve";

export default defineAgent({
  model: "openai/gpt-5.4-mini",
  description: "Review project architecture, module boundaries, interfaces, dependencies, migration risks, and maintainability. Return concrete findings and alternatives.",
  defaultTools: false,
});
