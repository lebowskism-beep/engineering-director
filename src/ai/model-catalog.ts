export const DEFAULT_AGENT_MODEL = "openai/gpt-oss-120b" as const;

export const GROQ_FREE_PLAN_QUOTA = {
  requestsPerMinute: 10,
  requestsPerDay: 100,
  tokensPerMinute: 8_000,
  tokensPerDay: 200_000,
} as const;

export const FREE_AGENT_MODELS = [
  { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B (Groq free)", provider: "Groq", billing: "free-api", operatingMode: "bounded-sessions", quota: GROQ_FREE_PLAN_QUOTA, description: "General-purpose agent model. Free plan: 10 RPM, 100 RPD, 8K TPM, 200K TPD per model, shared organization-wide. Groq excludes cached tokens; local estimates conservatively count them. Bounded sessions only, not continuous autonomous operation." },
  { id: "openai/gpt-oss-20b", label: "GPT-OSS 20B (Groq free)", provider: "Groq", billing: "free-api", operatingMode: "bounded-sessions", quota: GROQ_FREE_PLAN_QUOTA, description: "Smaller general-purpose agent model. Free plan: 10 RPM, 100 RPD, 8K TPM, 200K TPD per model, shared organization-wide. Groq excludes cached tokens; local estimates conservatively count them. Bounded sessions only, not continuous autonomous operation." },
  { id: "qwen/qwen3.8-27b", label: "Qwen 3.8 27B (Groq free)", provider: "Groq", billing: "free-api", operatingMode: "bounded-sessions", quota: GROQ_FREE_PLAN_QUOTA, description: "General-purpose model with tool-use support. Free plan: 10 RPM, 100 RPD, 8K TPM, 200K TPD per model, shared organization-wide. Groq excludes cached tokens; local estimates conservatively count them. Bounded sessions only, not continuous autonomous operation." },
] as const;

export const GROQ_SPECIALIZED_MODELS = [
  { id: "openai/gpt-oss-safeguard-20b", label: "GPT-OSS Safeguard 20B (safety-specialized, not a general coding model)", provider: "Groq", billing: "free-api", operatingMode: "bounded-sessions", quota: { requestsPerMinute: 3, requestsPerDay: 100, tokensPerMinute: 2_000, tokensPerDay: 200_000 }, description: "Safety-specialized model for moderation and policy classification. Not suitable as the general-purpose engineering agent model." },
] as const;

export type GroqSpecializedModelId = (typeof GROQ_SPECIALIZED_MODELS)[number]["id"];

export const PROVIDER_POOL_MODELS = [
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Google free tier)", provider: "Google Gemini", description: "Workhorse tier. Free-tier reference ceiling is 500 RPD with a conservative 15 RPM/250K TPM cap; exact project/model quotas must be verified in AI Studio. Prompts and responses may be used to improve Google products; sensitive code is blocked." },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Google free tier)", provider: "Google Gemini", description: "Higher-reasoning tier. Free-tier reference ceiling is 20 RPD with a conservative 5 RPM/250K TPM cap; exact project/model quotas must be verified in AI Studio. Prompts and responses may be used to improve Google products; sensitive code is blocked." },
  { id: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "Nemotron 3.5 Lightning (NVIDIA NIM trial)", provider: "NVIDIA NIM", description: "Internal testing/evaluation only, not production-authorized. Self-capped at 40 RPM and 400 requests per rolling 24 hours. Inputs and outputs may be recorded to improve NVIDIA products; sensitive code is blocked." },
  { id: "@cf/google/gemma-4-26b-a4b-it", label: "Gemma 4 26B A4B (Cloudflare Workers AI free)", provider: "Cloudflare Workers AI", description: "Small-task and tool-capable tier. 10,000 Neurons/day, reset at 00:00 UTC. Free-plan-only; fails closed at the cap. Zero data retention." },
] as const;
export type FreeAgentModelId = (typeof FREE_AGENT_MODELS)[number]["id"];
export const AGENT_MODELS = [
  { id: "openai/gpt-5.4-mini", label: "GPT-5.4 Mini", provider: "OpenAI", billing: "paid-api", description: "Lower-cost default for everyday coding and iterative work." },
  { id: "openai/gpt-5.5", label: "GPT-5.5", provider: "OpenAI", billing: "paid-api", description: "Previous-generation higher-capability model for complex engineering tasks." },
  { id: "openai/gpt-6.3-astra", label: "GPT-6.3 Astra", provider: "OpenAI", billing: "paid-api", description: "Flagship model for complex coding, visual design, and demanding engineering tasks." },
  { id: "openai/gpt-6.2-sol", label: "GPT-6.2 Sol", provider: "OpenAI", billing: "paid-api", description: "Everyday coding and agent workflows with strong reasoning." },
  { id: "openai/gpt-6.1-terra", label: "GPT-6.1 Terra", provider: "OpenAI", billing: "paid-api", description: "Fast model for visual reasoning, computer use, and technical writing." },
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna", provider: "OpenAI", billing: "paid-api", description: "Efficient model for focused, high-volume tasks." },
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", provider: "Anthropic", billing: "paid-api", description: "Previous-generation Anthropic model for coding and professional engineering work." },
  { id: "anthropic/claude-sonnet-5.6", label: "Claude Sonnet 5.6", provider: "Anthropic", billing: "paid-api", description: "Latest Sonnet model for coding, tool use, and long-horizon agent work." },
] as const;
export type AgentModelId = FreeAgentModelId | (typeof AGENT_MODELS)[number]["id"];
const AGENT_MODEL_IDS: ReadonlySet<string> = new Set([...FREE_AGENT_MODELS, ...AGENT_MODELS].map((model) => model.id));
const FREE_AGENT_MODEL_IDS: ReadonlySet<string> = new Set(FREE_AGENT_MODELS.map((model) => model.id));
export function isSupportedAgentModel(value: unknown): value is AgentModelId {
  return typeof value === "string" && AGENT_MODEL_IDS.has(value);
}
export function isFreeAgentModel(value: unknown): value is FreeAgentModelId {
  return typeof value === "string" && FREE_AGENT_MODEL_IDS.has(value);
}
export function getAgentModelLabel(value: string): string {
  return FREE_AGENT_MODELS.find((model) => model.id === value)?.label ?? GROQ_SPECIALIZED_MODELS.find((model) => model.id === value)?.label ?? PROVIDER_POOL_MODELS.find((model) => model.id === value)?.label ?? AGENT_MODELS.find((model) => model.id === value)?.label ?? "Unknown model";
}

export function getAgentModelDisclosure(value: string): string | undefined {
  return FREE_AGENT_MODELS.find((model) => model.id === value)?.description ??
    GROQ_SPECIALIZED_MODELS.find((model) => model.id === value)?.description ??
    PROVIDER_POOL_MODELS.find((model) => model.id === value)?.description;
}
