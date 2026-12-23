import { describe, expect, it } from "vitest";
import {
  createLiveContextAppend,
  LiveVoiceTranscriptLedger,
  parseLiveServerEvent,
} from "./live-voice-protocol.js";

describe("LiveVoiceTranscriptLedger", () => {
  it("assembles user transcript deltas for a client delegation", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    ledger.record({ type: "session.input_transcript.delta", delta: "Build ", start_ms: 0, end_ms: 200 });
    ledger.record({ type: "session.input_transcript.delta", delta: "a test suite.", start_ms: 200, end_ms: 600 });
    expect(ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 700,
      delegation: { id: "delegation-1", target: "client" },
    })).toMatchObject({ delegationId: "delegation-1", message: "Build a test suite." });
  });

  it("keeps prior user and assistant transcript context for short follow-up replies", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    ledger.record({ type: "session.input_transcript.delta", delta: "Find the failing test.", start_ms: 0, end_ms: 300 });
    ledger.record({ type: "session.output_transcript.delta", delta: "Which test file should I inspect?", start_ms: 400, end_ms: 800 });
    ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 850,
      delegation: { id: "delegation-2", target: "client" },
    });

    ledger.record({ type: "session.input_transcript.delta", delta: "The mobile client one.", start_ms: 900, end_ms: 1_200 });
    const followUp = ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 1_300,
      delegation: { id: "delegation-3", target: "client" },
    });

    expect(followUp?.message).toBe("The mobile client one.");
    expect(followUp?.context).toContain("User: Find the failing test.");
    expect(followUp?.context).toContain("Assistant: Which test file should I inspect?");
    expect(followUp?.context).not.toContain("The mobile client one.");
  });

  it("does not include assistant speech in the latest user request", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    ledger.record({ type: "session.input_transcript.delta", delta: "Inspect the build.", start_ms: 0, end_ms: 400 });
    ledger.record({ type: "session.output_transcript.delta", delta: "I will inspect it.", start_ms: 500, end_ms: 900 });
    expect(ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 950,
      delegation: { id: "delegation-4", target: "client" },
    })?.message).toBe("Inspect the build.");
  });

  it("does not consume delegations owned by another backend", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    ledger.record({ type: "session.input_transcript.delta", delta: "Check this.", start_ms: 0, end_ms: 300 });
    expect(ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 400,
      delegation: { id: "delegation-5", target: "responses" },
    })).toBeNull();
  });

  it("keeps later requests separate while retaining earlier transcript context", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    ledger.record({ type: "session.input_transcript.delta", delta: "Find the error.", start_ms: 0, end_ms: 300 });
    ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 400,
      delegation: { id: "delegation-6", target: "client" },
    });
    ledger.record({ type: "session.input_transcript.delta", delta: "Now fix it.", start_ms: 900, end_ms: 1_200 });
    const next = ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 1_300,
      delegation: { id: "delegation-7", target: "client" },
    });
    expect(next?.message).toBe("Now fix it.");
    expect(next?.context).toContain("User: Find the error.");
    expect(next?.context).not.toContain("Now fix it.");
  });

  it("returns an empty task when transcript evidence is absent", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    expect(ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 500,
      delegation: { id: "delegation-8", target: "client" },
    })).toEqual({ delegationId: "delegation-8", message: "", context: "" });
  });

  it("parses only JSON objects with a string event type", () => {
    expect(parseLiveServerEvent('{"type":"session.started"}')).toEqual({ type: "session.started" });
    expect(parseLiveServerEvent("not-json")).toBeNull();
    expect(parseLiveServerEvent('{"delta":"missing type"}')).toBeNull();
    expect(parseLiveServerEvent({ type: "session.started" })).toBeNull();
  });

  it("builds correlated context append events and bounds their content", () => {
    expect(createLiveContextAppend(
      "session.commentary.append", "delegation-9", "Verified result", "client-event-9",
    )).toEqual({
      type: "session.commentary.append",
      event_id: "client-event-9",
      delegation_id: "delegation-9",
      content: "Verified result",
    });
    expect(createLiveContextAppend(
      "session.thinking.append", "delegation-9", "x".repeat(2_000), "client-event-10",
    ).content).toHaveLength(1_600);
  });
});
