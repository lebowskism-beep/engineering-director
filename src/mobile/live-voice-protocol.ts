export interface LiveTranscriptDelta {
  role: "user" | "assistant";
  text: string;
  startMs: number;
  endMs: number;
}

export interface ClientDelegation {
  delegationId: string;
  message: string;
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
  private readonly userFragments: LiveTranscriptDelta[] = [];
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
      typeof startMs !== "number" ||
      !Number.isFinite(startMs) ||
      typeof endMs !== "number" ||
      !Number.isFinite(endMs) ||
      endMs < startMs
    ) {
      return null;
    }

    const fragment: LiveTranscriptDelta = {
      role,
      text: event.delta,
      startMs,
      endMs,
    };
    if (role === "user") {
      this.userFragments.push(fragment);
      if (this.userFragments.length > 500) this.userFragments.splice(0, this.userFragments.length - 500);
    }
    return fragment;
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
    const fragments = this.userFragments.filter((fragment) =>
      fragment.startMs >= this.lastDelegationOffset &&
      fragment.startMs <= offsetMs + 1_000 &&
      fragment.endMs >= this.lastDelegationOffset
    );
    const message = fragments.map((fragment) => fragment.text).join("").trim();

    this.lastDelegationOffset = offsetMs;
    for (let index = this.userFragments.length - 1; index >= 0; index -= 1) {
      if (this.userFragments[index]!.endMs <= offsetMs) this.userFragments.splice(index, 1);
    }

    return { delegationId: delegation.id, message };
  }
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
    content: content.slice(0, 1_600),
  };
}
