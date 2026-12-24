export const DEFAULT_AGENT_MODEL = "openai/gpt-5.4-mini" as const;

export const AGENT_MODELS = [
  {
    id: "openai/gpt-5.4-mini",
    label: "GPT-5.4 Mini",
    provider: "OpenAI",
    billing: "paid-api",
    description: "Lower-cost default for everyday coding and iterative work.",
  },
  {
    id: "openai/gpt-5.5",
    label: "GPT-5.5",
    provider: "OpenAI",
    billing: "paid-api",
    description: "Previous-generation higher-capability model for complex engineering tasks.",
  },
  {
    id: "openai/gpt-6.3-astra",
    label: "GPT-6.3 Astra",
    provider: "OpenAI",
    billing: "paid-api",
    description: "Flagship model for complex coding, visual design, and demanding engineering work.",
  },
  {
    id: "openai/gpt-6.2-sol",
    label: "GPT-6.2 Sol",
    provider: "OpenAI",
    billing: "paid-api",
    description: "Everyday coding and agent workflows with strong reasoning.",
  },
  {
    id: "openai/gpt-6.1-terra",
    label: "GPT-6.1 Terra",
    provider: "OpenAI",
    billing: "paid-api",
    description: "Fast model for visual reasoning, computer use, and technical writing.",
  },
  {
    id: "openai/gpt-6-luna",
    label: "GPT-6 Luna",
    provider: "OpenAI",
    billing: "paid-api",
    description: "Efficient model for focused, high-volume tasks.",
  },
  {
    id: "anthropic/claude-sonnet-5.5",
    label: "Claude Sonnet 5.5",
    provider: "Anthropic",
    billing: "paid-api",
    description: "Previous-generation Anthropic model for coding and professional engineering work.",
  },
  {
    id: "anthropic/claude-sonnet-5.6",
    label: "Claude Sonnet 5.6",
    provider: "Anthropic",
    billing: "paid-api",
    description: "Latest Sonnet model for coding, tool use, and long-horizon agent work.",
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
