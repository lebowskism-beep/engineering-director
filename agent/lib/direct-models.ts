import type { EveLanguageModel } from "eve";
import { anthropic } from "eve/models/anthropic";
import { openai } from "eve/models/openai";
import type { AgentModelId } from "../../src/ai/model-catalog.js";

export interface DirectAgentModelSelection {
  readonly model: EveLanguageModel;
  readonly modelContextWindowTokens: number;
}

/**
 * Creates only the direct provider models in the application's reviewed allowlist.
 * Model identifiers are mapped explicitly; callers cannot select arbitrary providers.
 */
export function createDirectAgentModelSelection(
  modelId: AgentModelId,
): DirectAgentModelSelection {
  switch (modelId) {
    case "openai/gpt-5.4-mini":
      return { model: openai(modelId), modelContextWindowTokens: 400_000 };
    case "openai/gpt-5.5":
      return { model: openai(modelId), modelContextWindowTokens: 1_050_000 };
    case "openai/gpt-6.3-astra":
    case "openai/gpt-6.2-sol":
    case "openai/gpt-6.1-terra":
    case "openai/gpt-6-luna":
      return { model: openai(modelId), modelContextWindowTokens: 1_050_000 };
    case "anthropic/claude-sonnet-5.5":
      return { model: anthropic("claude-sonnet-5-5"), modelContextWindowTokens: 1_000_000 };
    case "anthropic/claude-sonnet-5.6":
      return { model: anthropic("claude-sonnet-5-6"), modelContextWindowTokens: 1_000_000 };
    default:
      throw new Error(`Direct model "${modelId}" is not in the reviewed provider allowlist.`);
  }
}

export function isDirectModelRoutingEnabled(
  value: string | undefined = process.env.ENGINEERING_DIRECT_MODEL_ROUTING,
): boolean {
  return value === "direct";
}

export type AgentModelRoutingMode =
  | "local"
  | "direct"
  | "gateway"
  | "groq"
  | "openrouter"
  | "open-weight";

/**
 * Fail closed when no model route is explicitly configured. Metered hosted
 * open-weight inference is a separate, explicit route and remains disabled
 * until its operator enable flag is set.
 */
export function resolveAgentModelRoutingMode(
  value: string | undefined = process.env.ENGINEERING_DIRECT_MODEL_ROUTING,
): AgentModelRoutingMode {
  if (
    value === "local" ||
    value === "direct" ||
    value === "gateway" ||
    value === "groq" ||
    value === "openrouter" ||
    value === "open-weight"
  ) {
    return value;
  }
  throw new Error(
    "Agent model routing is not configured. Set ENGINEERING_DIRECT_MODEL_ROUTING to local (Ollama), groq (hosted Groq), openrouter (free-model router), open-weight (metered hosted Qwen, separately disabled by default), direct (metered provider SDK), or gateway (metered Vercel AI Gateway).",
  );
}
