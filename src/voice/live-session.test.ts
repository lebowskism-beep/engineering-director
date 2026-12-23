import { describe, expect, it, vi } from "vitest";
import { createLiveVoiceSession, LiveVoiceProviderError } from "./live-session.js";
import type { LiveVoiceHistoryItem } from "../mobile/live-voice-protocol.js";

const OFFER = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const ANSWER = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const SAFETY_ID = "a".repeat(64);

describe("createLiveVoiceSession", () => {
  it("creates a GPT-Live client-delegation session and returns the SDP answer", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      session: { id: "live_session_123" },
      transport: { type: "webrtc", sdp: ANSWER },
    }), { status: 201 }));

    const result = await createLiveVoiceSession({
      apiKey: "server-only-key",
      sdp: OFFER,
      safetyIdentifier: SAFETY_ID,
      fetcher,
    });

    expect(result).toEqual({ sessionId: "live_session_123", answerSdp: ANSWER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/live/sessions");
    expect(init?.headers).toMatchObject({
      Authorization: "Bearer server-only-key",
      "OpenAI-Safety-Identifier": SAFETY_ID,
    });
    const body = JSON.parse(String(init?.body));
    expect(body.session).toMatchObject({
      model: "gpt-live-1.2",
      delegation: { type: "client", acknowledgement_delay_ms: 800 },
      audio: { output: { voice: "marin" } },
    });
    expect(body.session.instructions).toContain(
      "Application-supplied task status context is last-known factual context",
    );
    expect(body.transport).toEqual({ type: "webrtc", sdp: OFFER });
  });

  it("seeds a new live session with validated prior conversation history", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      session: { id: "live_session_history" },
      transport: { type: "webrtc", sdp: ANSWER },
    }), { status: 201 }));
    const history: LiveVoiceHistoryItem[] = [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Find the failing test." }],
      },
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "I will inspect the test output." }],
      },
    ];

    await createLiveVoiceSession({
      apiKey: "server-only-key",
      sdp: OFFER,
      safetyIdentifier: SAFETY_ID,
      history,
      fetcher,
    });

    const [, init] = fetcher.mock.calls[0]!;
    const body = JSON.parse(String(init?.body));
    expect(body.session.input).toEqual(history);
  });

  it("rejects malformed startup history before calling the provider", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(createLiveVoiceSession({
      apiKey: "server-only-key",
      sdp: OFFER,
      safetyIdentifier: SAFETY_ID,
      history: [{
        type: "message",
        role: "system",
        content: [],
      }] as never,
      fetcher,
    })).rejects.toThrow("The live voice conversation history is invalid.");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("allows a selected voice while retaining client delegation", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      session: { id: "live_session_456" },
      transport: { type: "webrtc", sdp: ANSWER },
    }), { status: 201 }));

    await createLiveVoiceSession({
      apiKey: "server-only-key",
      sdp: OFFER,
      safetyIdentifier: SAFETY_ID,
      voice: "cedar",
      fetcher,
    });

    const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(body.session.audio.output.voice).toBe("cedar");
    expect(body.session.delegation.type).toBe("client");
  });

  it("rejects an offer without an audio media section before requesting a provider session", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(createLiveVoiceSession({
      apiKey: "server-only-key",
      sdp: "v=0\r\nm=application 9 DTLS/SCTP 5000\r\n",
      safetyIdentifier: SAFETY_ID,
      fetcher,
    })).rejects.toThrow("A valid WebRTC audio offer is required.");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects oversized offers before requesting a provider session", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(createLiveVoiceSession({
      apiKey: "server-only-key",
      sdp: `v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n${"x".repeat(128_000)}`,
      safetyIdentifier: SAFETY_ID,
      fetcher,
    })).rejects.toThrow("A valid WebRTC audio offer is required.");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("maps provider rejection without exposing provider response text", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("private provider details", { status: 429 }),
    );
    await expect(createLiveVoiceSession({
      apiKey: "server-only-key",
      sdp: OFFER,
      safetyIdentifier: SAFETY_ID,
      fetcher,
    })).rejects.toMatchObject({ name: "LiveVoiceProviderError", status: 429 });
  });

  it("rejects incomplete provider session payloads", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ session: {}, transport: { sdp: ANSWER } }), { status: 201 }),
    );
    await expect(createLiveVoiceSession({
      apiKey: "server-only-key",
      sdp: OFFER,
      safetyIdentifier: SAFETY_ID,
      fetcher,
    })).rejects.toMatchObject({ status: 502 });
  });

  it("requires a privacy-preserving safety identifier", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(createLiveVoiceSession({
      apiKey: "server-only-key",
      sdp: OFFER,
      safetyIdentifier: "user-123",
      fetcher,
    })).rejects.toThrow("A valid privacy-preserving safety identifier is required.");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
