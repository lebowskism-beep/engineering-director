export const GROQ_FREE_PLAN_QUOTA = {
  requestsPerMinute: 10,
  requestsPerDay: 100,
  tokensPerMinute: 8_000,
  tokensPerDay: 200_000,
} as const;

export const FREE_AGENT_MODELS = [
  { id: "qwen/qwen3.8-27b", label: "Qwen 3.8 27B (Groq free)", provider: "Groq", billing: "free-api", operatingMode: "bounded-sessions", capabilities: { contextWindowTokens: 131_072, maxOutputTokens: 16_384, reasoning: true, toolCalling: true, parallelToolCalling: true, vision: true, maxImagesPerRequest: 3, sourceUrl: "https://console.groq.com/docs/model/qwen/qwen3.8-27b", verifiedAt: "2026-12-30" }, quota: GROQ_FREE_PLAN_QUOTA, description: "General-purpose model with tool-use support. Free plan: 10 RPM, 100 RPD, 8K TPM, 200K TPD per model, shared organization-wide. Groq excludes cached tokens; local estimates conservatively count them. Bounded sessions only, not continuous autonomous operation." },
 ] as const;

export const GROQ_FALLBACK_MODELS = [
  { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B (Groq free, fallback only)", provider: "Groq", billing: "free-api", operatingMode: "bounded-sessions", quota: GROQ_FREE_PLAN_QUOTA, description: "Secondary fallback only. Not exposed as a primary model preference. Free plan: 10 RPM, 100 RPD, 8K TPM, 200K TPD per model, shared organization-wide." },
] as const;
export type GroqFallbackModelId = (typeof GROQ_FALLBACK_MODELS)[number]["id"];
export type GroqAgentModelId = FreeAgentModelId | GroqFallbackModelId;

export const GROQ_SPECIALIZED_MODELS: readonly { id: string; label: string; description: string }[] = [];

export type GroqSpecializedModelId = never;

export const PROVIDER_POOL_MODELS = [
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Google free tier)", provider: "Google Gemini", description: "Not activated for tool calls yet. Gemini 3 requires exact thought-signature preservation across multi-turn and parallel tool calls; current OpenAI-compatible adapter cannot prove this. Native signature-preserving integration is required. Free-tier quota is project/model-specific and must be read from AI Studio." },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Google free tier)", provider: "Google Gemini", description: "Not activated for tool calls yet. Gemini 3 requires exact thought-signature preservation across multi-turn and parallel tool calls; current OpenAI-compatible adapter cannot prove this. Native signature-preserving integration is required. Free-tier quota is project/model-specific and must be read from AI Studio." },
  { id: "moonshotai/kimi-k3.1-pro", label: "Kimi K3.1 Pro (NVIDIA NIM trial)", provider: "NVIDIA NIM", description: "Candidate for coding and agentic evaluation; not admitted until Engineering Director benchmark evidence passes. Internal testing/evaluation only, never production. NVIDIA API Trial Terms prohibit confidential/sensitive inputs. Shared NVIDIA account self-cap: 40 RPM / 400 requests per rolling 24 hours." },
  { id: "z-ai/glm-5.3-flash", label: "GLM-5.3-Flash (NVIDIA NIM trial)", provider: "NVIDIA NIM", description: "Candidate for coding evaluation; not admitted until Engineering Director benchmark evidence passes. Internal testing/evaluation only, never production. NVIDIA API Trial Terms prohibit confidential/sensitive inputs. Shared NVIDIA account self-cap: 40 RPM / 400 requests per rolling 24 hours." },
  { id: "nvidia/nemotron-3-ultra-550b-a55b", label: "Nemotron 3 Ultra (NVIDIA NIM trial)", provider: "NVIDIA NIM", description: "Candidate for reasoning and tool-call evaluation; not admitted until Engineering Director benchmark evidence passes. Internal testing/evaluation only, never production. NVIDIA API Trial Terms prohibit confidential/sensitive inputs. Shared NVIDIA account self-cap: 40 RPM / 400 requests per rolling 24 hours." },
  { id: "@cf/qwen/qwen3.8-27b", label: "Qwen 3.8 27B (Cloudflare Workers AI free)", provider: "Cloudflare Workers AI", description: "Candidate coding model with function calling; not admitted until Engineering Director benchmark evidence passes. Shared 10,000 Neurons/day account allocation, resets at 00:00 UTC. Free-plan-only; fails closed at the cap." },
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
export type AgentModelId = FreeAgentModelId | GroqFallbackModelId | (typeof AGENT_MODELS)[number]["id"];
const AGENT_MODEL_IDS: ReadonlySet<string> = new Set([...FREE_AGENT_MODELS, ...GROQ_FALLBACK_MODELS, ...AGENT_MODELS].map((model) => model.id));
const FREE_AGENT_MODEL_IDS: ReadonlySet<string> = new Set(FREE_AGENT_MODELS.map((model) => model.id));
export function isSupportedAgentModel(value: unknown): value is AgentModelId {
  return typeof value === "string" && AGENT_MODEL_IDS.has(value);
}
export function isFreeAgentModel(value: unknown): value is FreeAgentModelId {
  return typeof value === "string" && FREE_AGENT_MODEL_IDS.has(value);
}
export function getAgentModelLabel(value: string): string {
  return FREE_AGENT_MODELS.find((model) => model.id === value)?.label ?? GROQ_FALLBACK_MODELS.find((model) => model.id === value)?.label ?? GROQ_SPECIALIZED_MODELS.find((model) => model.id === value)?.label ?? PROVIDER_POOL_MODELS.find((model) => model.id === value)?.label ?? AGENT_MODELS.find((model) => model.id === value)?.label ?? "Unknown model";
}

export function getAgentModelDisclosure(value: string): string | undefined {
  return FREE_AGENT_MODELS.find((model) => model.id === value)?.description ??
    GROQ_FALLBACK_MODELS.find((model) => model.id === value)?.description ??
    GROQ_SPECIALIZED_MODELS.find((model) => model.id === value)?.description ??
    PROVIDER_POOL_MODELS.find((model) => model.id === value)?.description;
}


/**
 * Server-side capability metadata for routing and request validation.
 * Provider documentation is the source of truth; this registry must be
 * updated and re-evaluated whenever a model or provider changes its limits.
 */
export type AgentModelCapabilities = {
  contextWindowTokens: number;
  maxOutputTokens: number;
  reasoning: boolean;
  toolCalling: boolean;
  vision: boolean;
  parallelToolCalling: boolean;
  maxImagesPerRequest: number;
  sourceUrl: string;
  verifiedAt: string;
};

export function getAgentModelCapabilities(value: string): AgentModelCapabilities | null {
  const model = FREE_AGENT_MODELS.find((candidate) => candidate.id === value);
  return model?.capabilities ?? null;
}
