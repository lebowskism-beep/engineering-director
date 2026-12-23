import { isLiveVoiceId, type LiveVoiceId } from "./voice-catalog.js";
import {
  parseLiveVoiceHistory,
  type LiveVoiceHistoryItem,
} from "../mobile/live-voice-protocol.js";

const LIVE_SESSIONS_ENDPOINT = "https://api.openai.com/v1/live/sessions";
const MAX_SDP_LENGTH = 128_000;

const LIVE_SESSION_INSTRUCTIONS = [
  "You are the spoken conversation interface for Engineering Director.",
  "Keep the live conversation natural, concise, and easy to interrupt.",
  "Delegate requests that require research, coding, workspace access, or platform tools to the client backend.",
  "Do not attempt to perform backend tasks yourself and do not claim they are complete until the backend confirms the result.",
  "Ask a focused clarification when the request is ambiguous or a consequential action needs confirmation.",
  "The application preserves recent transcript context and processes delegated tasks sequentially.",
  "When a new request arrives while another agent task is running, the application queues it. Do not claim it has started or that earlier work was cancelled.",
  "Application-supplied task status context is last-known factual context, not a new user request, and may be stale after a disconnect. Do not claim a task is currently running or completed unless a fresh workspace event confirms it.",
  "The user may interrupt, correct, or change the spoken conversation. Use the latest transcript context, and never claim a backend task was cancelled or changed unless the application confirms it.",
  "Never interpret spoken agreement as approval for a consequential action. The application must obtain the required explicit approval.",
].join(" ");

export interface CreateLiveVoiceSessionOptions {
  apiKey: string;
  sdp: string;
  safetyIdentifier: string;
  voice?: LiveVoiceId;
  history?: readonly LiveVoiceHistoryItem[];
  fetcher?: typeof fetch;
}

export interface LiveVoiceSession {
  sessionId: string;
  answerSdp: string;
}

export class LiveVoiceProviderError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "LiveVoiceProviderError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidLiveVoiceOffer(sdp: string): boolean {
  return (
    sdp.length > 0 &&
    sdp.length <= MAX_SDP_LENGTH &&
    /^v=0(?:\r?\n)/.test(sdp) &&
    /^m=audio\s/m.test(sdp)
  );
}

export async function createLiveVoiceSession(
  options: CreateLiveVoiceSessionOptions,
): Promise<LiveVoiceSession> {
  if (!options.apiKey.trim()) {
    throw new Error("The live voice provider is not configured.");
  }
  if (!/^[a-f0-9]{64}$/i.test(options.safetyIdentifier)) {
    throw new Error("A valid privacy-preserving safety identifier is required.");
  }
  if (options.voice !== undefined && !isLiveVoiceId(options.voice)) {
    throw new Error("The selected live voice is not supported.");
  }
  if (!isValidLiveVoiceOffer(options.sdp)) {
    throw new Error("A valid WebRTC audio offer is required.");
  }
  const history = parseLiveVoiceHistory(options.history ?? []);
  if (!history) throw new Error("The live voice conversation history is invalid.");

  const fetcher = options.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(LIVE_SESSIONS_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
        "OpenAI-Safety-Identifier": options.safetyIdentifier,
      },
      body: JSON.stringify({
        session: {
          model: "gpt-live-1.2",
          instructions: LIVE_SESSION_INSTRUCTIONS,
          ...(history.length > 0 ? { input: history } : {}),
          audio: { output: { voice: options.voice ?? "marin" } },
          delegation: {
            type: "client",
            acknowledgement_delay_ms: 800,
          },
        },
        transport: { type: "webrtc", sdp: options.sdp },
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new LiveVoiceProviderError("The live voice provider could not be reached.", 502);
  }

  if (!response.ok) {
    throw new LiveVoiceProviderError(
      "The live voice provider rejected the session request.",
      response.status,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new LiveVoiceProviderError("The live voice provider returned an invalid response.", 502);
  }

  if (!isRecord(payload) || !isRecord(payload.session) || !isRecord(payload.transport)) {
    throw new LiveVoiceProviderError("The live voice provider returned an incomplete session.", 502);
  }

  const sessionId = payload.session.id;
  const answerSdp = payload.transport.sdp;
  if (
    typeof sessionId !== "string" ||
    !/^live_[A-Za-z0-9_-]+$/.test(sessionId) ||
    typeof answerSdp !== "string" ||
    answerSdp.length === 0 ||
    answerSdp.length > MAX_SDP_LENGTH
  ) {
    throw new LiveVoiceProviderError("The live voice provider returned an invalid session.", 502);
  }

  return { sessionId, answerSdp };
}
