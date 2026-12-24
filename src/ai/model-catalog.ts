export const DEFAULT_AGENT_MODEL = "openai/gpt-5.4-mini" as const;

export const AGENT_MODELS = [
  {
    id: "openai/gpt-5.4-mini",
    label: "GPT-5.4 Mini",
    provider: "OpenAI",
    description: "Lower-cost default for everyday coding and iterative work.",
  },
  {
    id: "openai/gpt-5.5",
    label: "GPT-5.5",
    provider: "OpenAI",
    description: "Higher-capability model for complex, long-running engineering tasks.",
  },
  {
    id: "anthropic/claude-sonnet-5.5",
    label: "Claude Sonnet 5.5",
    provider: "Anthropic",
    description: "Anthropic alternative for coding and professional engineering work.",
  },
] as const;

export type AgentModelId = (typeof AGENT_MODELS)[number]["id"];

const AGENT_MODEL_IDS: ReadonlySet<string> = new Set(
  AGENT_MODELS.map((model) => model.id),
);

export function isSupportedAgentModel(value: unknown): value is AgentModelId {
  return typeof value === "string" && AGENT_MODEL_IDS.has(value);
}

export function getAgentModelLabel(value: string): string {
  return AGENT_MODELS.find((model) => model.id === value)?.label ?? "Unknown model";
}
