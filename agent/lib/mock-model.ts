import { mockModel } from "eve/evals";

interface ToolScript {
  readonly input?: unknown;
  readonly tool: string;
}

function parseToolScript(message: string | null): ToolScript | null {
  try {
    const parsed: unknown = JSON.parse(message ?? "");
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "tool" in parsed &&
      typeof parsed.tool === "string"
    ) {
      return parsed as ToolScript;
    }
  } catch {
    // Non-JSON messages receive a deterministic plain-text response.
  }
  return null;
}

/**
 * Offline-only model used by the Postgres Workflow eval.
 * Never enable EVE_MOCK_MODEL in a deployed environment.
 */
export const MOCK_MODELS = process.env.EVE_MOCK_MODEL === "1";

export const SCRIPTED_MODEL = mockModel(({ lastUserMessage, messages, toolResults }) => {
  if (messages.at(-1)?.role === "tool") return JSON.stringify(toolResults);
  const script = parseToolScript(lastUserMessage);
  return script
    ? { toolCalls: [{ input: script.input ?? {}, name: script.tool }] }
    : "Ready.";
});
