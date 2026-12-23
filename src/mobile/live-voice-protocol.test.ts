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
    })).toEqual({ delegationId: "delegation-1", message: "Build a test suite." });
  });

  it("does not include assistant speech in the delegated task", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    ledger.record({ type: "session.input_transcript.delta", delta: "Inspect the build.", start_ms: 0, end_ms: 400 });
    ledger.record({ type: "session.output_transcript.delta", delta: "I will inspect it.", start_ms: 500, end_ms: 900 });

    expect(ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 950,
      delegation: { id: "delegation-2", target: "client" },
    })?.message).toBe("Inspect the build.");
  });

  it("does not consume delegations owned by another backend", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    ledger.record({ type: "session.input_transcript.delta", delta: "Check this.", start_ms: 0, end_ms: 300 });

    expect(ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 400,
      delegation: { id: "delegation-3", target: "responses" },
    })).toBeNull();
  });

  it("keeps follow-up turns separate from the previous delegation", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    ledger.record({ type: "session.input_transcript.delta", delta: "Find the error.", start_ms: 0, end_ms: 300 });
    expect(ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 400,
      delegation: { id: "delegation-4", target: "client" },
    })?.message).toBe("Find the error.");

    ledger.record({ type: "session.input_transcript.delta", delta: "Now fix it.", start_ms: 900, end_ms: 1_200 });
    expect(ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 1_300,
      delegation: { id: "delegation-5", target: "client" },
    })?.message).toBe("Now fix it.");
  });

  it("returns an empty task when transcript evidence is absent", () => {
    const ledger = new LiveVoiceTranscriptLedger();
    expect(ledger.takeDelegation({
      type: "session.delegation.created",
      offset_ms: 500,
      delegation: { id: "delegation-6", target: "client" },
    })).toEqual({ delegationId: "delegation-6", message: "" });
  });

  it("parses only JSON objects with a string event type", () => {
    expect(parseLiveServerEvent('{"type":"session.started"}')).toEqual({ type: "session.started" });
    expect(parseLiveServerEvent("not-json")).toBeNull();
    expect(parseLiveServerEvent('{"delta":"missing type"}')).toBeNull();
    expect(parseLiveServerEvent({ type: "session.started" })).toBeNull();
  });

  it("builds correctly correlated context append events and bounds their content", () => {
    expect(createLiveContextAppend(
      "session.commentary.append",
      "delegation-7",
      "Verified result",
      "client-event-7",
    )).toEqual({
      type: "session.commentary.append",
      event_id: "client-event-7",
      delegation_id: "delegation-7",
      content: "Verified result",
    });
    expect(createLiveContextAppend(
      "session.thinking.append",
      "delegation-7",
      "x".repeat(2_000),
      "client-event-8",
    ).content).toHaveLength(1_600);
  });
});
