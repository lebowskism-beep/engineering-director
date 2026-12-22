export const DEFAULT_AGENT_MODEL = "openai/gpt-5.6-luna" as const;

export const AGENT_MODELS = [
  {
    id: "openai/gpt-5.6-luna",
    label: "GPT 5.6 Luna",
    provider: "OpenAI",
    description: "Fast, capable default for everyday engineering work.",
  },
  {
    id: "anthropic/claude-fable-5.2",
    label: "Claude Fable 5.2",
    provider: "Anthropic",
    description: "Alternative reasoning and coding model from Anthropic.",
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
