export interface LiveTranscriptDelta {
  role: "user" | "assistant";
  text: string;
  startMs: number;
  endMs: number;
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
const MAX_LIVE_CONTEXT_BYTES = 450;

function truncateLiveContext(content: string): string {
  let result = "";
  let bytes = 0;
  for (const character of content) {
    const codePoint = character.codePointAt(0)!;
    const characterBytes = codePoint <= 0x7f ? 1
      : codePoint <= 0x7ff ? 2
        : codePoint <= 0xffff ? 3 : 4;
    if (bytes + characterBytes > MAX_LIVE_CONTEXT_BYTES - 3) {
      return result + "…";
    }
    result += character;
    bytes += characterBytes;
  }
  return result;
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
    return [
      ...current.slice(0, -1),
      { ...last, text: last.text + fragment.text, endMs: fragment.endMs },
    ];
  }
  return [...current, fragment].slice(-40);
}
