export interface LiveTranscriptDelta {
  role: "user" | "assistant";
  text: string;
  startMs: number;
  endMs: number;
}

export const MAX_LIVE_TRANSCRIPT_FRAGMENTS = 40;
export const MAX_LIVE_TRANSCRIPT_CHARACTERS = 12_000;

function boundTranscript(fragments: readonly LiveTranscriptDelta[]): LiveTranscriptDelta[] {
  const bounded = fragments.slice(-MAX_LIVE_TRANSCRIPT_FRAGMENTS);
  let characters = bounded.reduce((total, fragment) => total + fragment.text.length, 0);
  while (bounded.length > 0 && characters > MAX_LIVE_TRANSCRIPT_CHARACTERS) {
    characters -= bounded.shift()!.text.length;
  }
  return bounded;
}

export function parseStoredVoiceTranscript(value: string | null): LiveTranscriptDelta[] {
  if (!value || value.length > 64_000) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const valid: LiveTranscriptDelta[] = [];
  for (const item of parsed.slice(-MAX_LIVE_TRANSCRIPT_FRAGMENTS * 2)) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const fragment = item as Record<string, unknown>;
    if (
      (fragment.role !== "user" && fragment.role !== "assistant") ||
      typeof fragment.text !== "string" || fragment.text.length === 0 ||
      fragment.text.length > MAX_LIVE_TRANSCRIPT_CHARACTERS ||
      typeof fragment.startMs !== "number" || !Number.isFinite(fragment.startMs) || fragment.startMs < 0 ||
      typeof fragment.endMs !== "number" || !Number.isFinite(fragment.endMs) || fragment.endMs < fragment.startMs
    ) continue;
    valid.push({
      role: fragment.role,
      text: fragment.text,
      startMs: fragment.startMs,
      endMs: fragment.endMs,
    });
  }
  return boundTranscript(valid);
}

export const LIVE_VOICE_TASK_CONTEXT_PREFIX = "Agent task status context (last known, not a live guarantee): ";

export function formatLiveVoiceTaskContext(content: string): string {
  const normalized = Array.from(content.trim()).slice(-1_000).join("");
  return normalized ? LIVE_VOICE_TASK_CONTEXT_PREFIX + normalized : "";
}

export function createLiveSessionContextAppend(
  content: string,
  eventId: string,
): Record<string, unknown> {
  return {
    type: "session.thinking.append",
    event_id: eventId,
    delegation_id: null,
    content: truncateLiveContext(content),
  };
}

export function appendLiveVoiceTaskContext(
  current: LiveTranscriptDelta[],
  content: string,
): LiveTranscriptDelta[] {
  const formatted = formatLiveVoiceTaskContext(content);
  if (!formatted) return current;
  const withoutPreviousStatus = current.filter(
    (fragment) => !fragment.text.startsWith(LIVE_VOICE_TASK_CONTEXT_PREFIX),
  );
  const last = withoutPreviousStatus[withoutPreviousStatus.length - 1];
  const offset = Math.max(0, last?.endMs ?? 0) + 1;
  return boundTranscript([
    ...withoutPreviousStatus,
    {
      role: "assistant",
      text: formatted,
      startMs: offset,
      endMs: offset,
    },
  ]);
}

export function formatLiveVoiceTranscriptContext(
  fragments: readonly LiveTranscriptDelta[],
): string {
  const bounded = boundTranscript(fragments);
  if (bounded.length === 0) return "";
  return [
    "Recent voice conversation transcript (context only; transcription may contain errors):",
    ...bounded.map((fragment) => fragment.text.startsWith(LIVE_VOICE_TASK_CONTEXT_PREFIX)
      ? fragment.text
      : (fragment.role === "user" ? "User: " : "Assistant: ") + fragment.text),
  ].join("\n");
}

export interface LiveVoiceHistoryItem {
  type: "message";
  role: "user" | "assistant";
  content: [{
    type: "input_text" | "output_text";
    text: string;
  }];
}

export const MAX_LIVE_SESSION_HISTORY_MESSAGES = 40;
export const MAX_LIVE_SESSION_HISTORY_MESSAGE_CHARACTERS = 2_000;
export const MAX_LIVE_SESSION_HISTORY_CHARACTERS = 4_000;

export function createLiveSessionHistory(
  fragments: readonly LiveTranscriptDelta[],
): LiveVoiceHistoryItem[] {
  const bounded = boundTranscript(fragments);
  const selected: LiveVoiceHistoryItem[] = [];
  let characters = 0;
  for (let index = bounded.length - 1; index >= 0; index -= 1) {
    const fragment = bounded[index]!;
    const remaining = MAX_LIVE_SESSION_HISTORY_CHARACTERS - characters;
    if (remaining <= 0) break;
    const messageLimit = Math.min(remaining, MAX_LIVE_SESSION_HISTORY_MESSAGE_CHARACTERS);
    const text = Array.from(fragment.text).slice(-messageLimit).join("");
    if (!text.trim()) continue;
    selected.unshift({
      type: "message",
      role: fragment.role,
      content: [{
        type: fragment.role === "user" ? "input_text" : "output_text",
        text,
      }],
    });
    characters += Array.from(text).length;
  }
  return selected;
}

export function parseLiveVoiceHistory(value: unknown): LiveVoiceHistoryItem[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_LIVE_SESSION_HISTORY_MESSAGES) return null;
  const history: LiveVoiceHistoryItem[] = [];
  let characters = 0;
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const message = item as Record<string, unknown>;
    if (
      message.type !== "message" ||
      (message.role !== "user" && message.role !== "assistant") ||
      !Array.isArray(message.content) ||
      message.content.length !== 1
    ) return null;
    const part = message.content[0];
    if (typeof part !== "object" || part === null || Array.isArray(part)) return null;
    const content = part as Record<string, unknown>;
    const expectedType = message.role === "user" ? "input_text" : "output_text";
    if (
      content.type !== expectedType ||
      typeof content.text !== "string" ||
      content.text.trim().length === 0 ||
      Array.from(content.text).length > MAX_LIVE_SESSION_HISTORY_MESSAGE_CHARACTERS
    ) return null;
    characters += Array.from(content.text).length;
    if (characters > MAX_LIVE_SESSION_HISTORY_CHARACTERS) return null;
    history.push({
      type: "message",
      role: message.role,
      content: [{ type: expectedType, text: content.text }],
    });
  }
  return history;
}

export interface ClientDelegation {
  delegationId: string;
  message: string;
  context: string;
}
export interface LiveServerEvent {
  type: string;
  [key: string]: unknown;
}
export function parseLiveServerEvent(value: unknown): LiveServerEvent | null {
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const event = parsed as Record<string, unknown>;
    return typeof event.type === "string" ? event as LiveServerEvent : null;
  } catch {
    return null;
  }
}
export class LiveVoiceTranscriptLedger {
  private readonly fragments: LiveTranscriptDelta[] = [];
  private lastDelegationOffset = 0;

  record(event: LiveServerEvent): LiveTranscriptDelta | null {
    const role = event.type === "session.input_transcript.delta"
      ? "user"
      : event.type === "session.output_transcript.delta"
        ? "assistant"
        : null;
    if (!role || typeof event.delta !== "string") return null;
    const startMs = event.start_ms;
    const endMs = event.end_ms;
    if (
      typeof startMs !== "number" || !Number.isFinite(startMs) ||
      typeof endMs !== "number" || !Number.isFinite(endMs) || endMs < startMs
    ) return null;

    const fragment: LiveTranscriptDelta = { role, text: event.delta, startMs, endMs };
    this.fragments.push(fragment);
    while (
      this.fragments.length > 500 ||
      this.fragments.reduce((total, item) => total + item.text.length, 0) > 12_000
    ) this.fragments.shift();
    return fragment;
  }

  hasPendingUserText(): boolean {
    return this.fragments.some((fragment) =>
      fragment.role === "user" &&
      fragment.startMs >= this.lastDelegationOffset &&
      fragment.endMs >= this.lastDelegationOffset
    );
  }

  takeDelegation(event: LiveServerEvent): ClientDelegation | null {
    if (event.type !== "session.delegation.created") return null;
    if (typeof event.offset_ms !== "number" || !Number.isFinite(event.offset_ms)) return null;
    if (typeof event.delegation !== "object" || event.delegation === null) return null;
    const delegation = event.delegation as Record<string, unknown>;
    if (delegation.target !== "client" || typeof delegation.id !== "string" || !delegation.id) {
      return null;
    }

    const offsetMs = event.offset_ms;
    const currentUserFragments = this.fragments.filter((fragment) =>
      fragment.role === "user" &&
      fragment.startMs >= this.lastDelegationOffset &&
      fragment.startMs <= offsetMs + 1_500 &&
      fragment.endMs >= this.lastDelegationOffset
    );
    const currentSet = new Set(currentUserFragments);
    const message = currentUserFragments.map((fragment) => fragment.text).join("").trim();
    const context = this.fragments
      .filter((fragment) => fragment.endMs <= offsetMs + 1_500 && !currentSet.has(fragment))
      .map((fragment) => `${fragment.role === "user" ? "User" : "Assistant"}: ${fragment.text}`)
      .join("\n")
      .slice(-8_000);

    this.lastDelegationOffset = Math.max(
      offsetMs,
      ...currentUserFragments.map((fragment) => fragment.endMs),
    );
    return { delegationId: delegation.id, message, context };
  }
}
const MAX_LIVE_CONTEXT_CHARACTERS = 1_600;

function truncateLiveContext(content: string): string {
  const characters = Array.from(content);
  if (characters.length <= MAX_LIVE_CONTEXT_CHARACTERS) return content;
  return characters.slice(0, MAX_LIVE_CONTEXT_CHARACTERS - 1).join("") + "…";
}

export function createLiveContextAppend(
  type: "session.thinking.append" | "session.commentary.append",
  delegationId: string,
  content: string,
  eventId: string,
): Record<string, string> {
  return {
    type,
    event_id: eventId,
    delegation_id: delegationId,
    content: truncateLiveContext(content),
  };
}

export function appendTranscriptFragment(
  current: LiveTranscriptDelta[],
  fragment: LiveTranscriptDelta,
): LiveTranscriptDelta[] {
  const last = current[current.length - 1];
  if (
    last &&
    last.role === fragment.role &&
    fragment.startMs >= last.endMs &&
    fragment.startMs - last.endMs <= 1_500
  ) {
    return boundTranscript([
      ...current.slice(0, -1),
      { ...last, text: last.text + fragment.text, endMs: fragment.endMs },
    ]);
  }
  return boundTranscript([...current, fragment]);
}
