import { describe, expect, it } from "vitest";
import {
  decodeSpritesExecFrame,
  decodeSpritesExecSessionInfo,
  encodeSpritesExecStdin,
  encodeSpritesExecStdinEof,
} from "./sprites/exec-protocol.js";

describe("Sprites exec WebSocket protocol", () => {
  it("preserves stdout and stderr as raw bytes", () => {
    expect(decodeSpritesExecFrame(Uint8Array.of(1, 0, 255, 65))).toEqual({
      type: "stdout",
      data: Uint8Array.of(0, 255, 65),
    });
    expect(decodeSpritesExecFrame(Uint8Array.of(2, 195, 40))).toEqual({
      type: "stderr",
      data: Uint8Array.of(195, 40),
    });
  });

  it("decodes the one-byte exit status", () => {
    expect(decodeSpritesExecFrame(Uint8Array.of(3, 0))).toEqual({
      type: "exit",
      exitCode: 0,
    });
    expect(decodeSpritesExecFrame(Uint8Array.of(3, 255))).toEqual({
      type: "exit",
      exitCode: 255,
    });
  });

  it("accepts ArrayBuffer messages", () => {
    expect(decodeSpritesExecFrame(Uint8Array.of(1, 7, 8).buffer)).toEqual({
      type: "stdout",
      data: Uint8Array.of(7, 8),
    });
  });

  it("rejects empty, unknown, and malformed inbound frames", () => {
    expect(() => decodeSpritesExecFrame(new Uint8Array())).toThrow("frame is empty");
    expect(() => decodeSpritesExecFrame(Uint8Array.of(9, 1))).toThrow("Unsupported inbound");
    expect(() => decodeSpritesExecFrame(Uint8Array.of(3))).toThrow("exactly one");
    expect(() => decodeSpritesExecFrame(Uint8Array.of(3, 1, 2))).toThrow("exactly one");
    expect(() => decodeSpritesExecFrame(Uint8Array.of(0, 1))).toThrow("Unsupported inbound");
    expect(() => decodeSpritesExecFrame(Uint8Array.of(4))).toThrow("Unsupported inbound");
  });

  it("requires a valid initial session_info text message", () => {
    expect(decodeSpritesExecSessionInfo('{"type":"session_info","session_id":"exec-123","tty":false}')).toEqual({
      sessionId: "exec-123",
      tty: false,
    });
    expect(() => decodeSpritesExecSessionInfo("not json")).toThrow("not valid JSON");
    expect(() => decodeSpritesExecSessionInfo('{"type":"other","session_id":"exec-123"}')).toThrow("valid session_info");
    expect(() => decodeSpritesExecSessionInfo('{"type":"session_info","session_id":"","tty":false}')).toThrow("valid session_info");
    expect(() => decodeSpritesExecSessionInfo('{"type":"session_info","session_id":"exec-123","tty":true}')).toThrow("valid session_info");
    expect(() => decodeSpritesExecSessionInfo('{"type":"session_info","session_id":"exec-123"}')).toThrow("valid session_info");
  });

  it("encodes stdin and EOF without text conversion", () => {
    expect(encodeSpritesExecStdin(Uint8Array.of(0, 255, 65))).toEqual(
      Uint8Array.of(0, 0, 255, 65),
    );
    expect(encodeSpritesExecStdin(new Uint8Array())).toEqual(Uint8Array.of(0));
    expect(encodeSpritesExecStdinEof()).toEqual(Uint8Array.of(4));
  });
});
