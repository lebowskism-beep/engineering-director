import { describe, expect, it } from "vitest";
import {
  MAX_UNREAL_BRIDGE_REQUEST_BYTES,
  UNREAL_BRIDGE_PROTOCOL_VERSION,
  parseUnrealBridgeRequest,
} from "./bridge-protocol.js";

const requestId = "2f8a7c30-3f12-4a8e-9b21-8e5a6c2d14f0";

describe("versioned Unreal local bridge request protocol", () => {
  it("accepts a capabilities request with the current protocol version", () => {
    expect(parseUnrealBridgeRequest(JSON.stringify({
      protocolVersion: UNREAL_BRIDGE_PROTOCOL_VERSION,
      requestId,
      command: "capabilities",
    }))).toEqual({
      ok: true,
      request: {
        protocolVersion: 1,
        requestId,
        command: "capabilities",
      },
    });
  });

  it("accepts read-only project discovery with a project-relative descriptor path", () => {
    expect(parseUnrealBridgeRequest(JSON.stringify({
      protocolVersion: 1,
      requestId,
      command: "discover-project",
      projectPath: "Games/Prototype/Prototype.uproject",
    }))).toMatchObject({
      ok: true,
      request: {
        command: "discover-project",
        projectPath: "Games/Prototype/Prototype.uproject",
      },
    });
  });

  it("rejects oversized requests before JSON parsing", () => {
    const result = parseUnrealBridgeRequest(" ".repeat(MAX_UNREAL_BRIDGE_REQUEST_BYTES + 1));
    expect(result).toMatchObject({ ok: false, reason: "request_too_large" });
  });

  it("rejects malformed JSON and non-object envelopes", () => {
    for (const raw of ["{", "null", "[]", '"text"']) {
      expect(parseUnrealBridgeRequest(raw)).toMatchObject({
        ok: false,
        reason: raw === "{" ? "invalid_json" : "invalid_request",
      });
    }
  });

  it("rejects unsupported protocol versions and malformed request IDs", () => {
    expect(parseUnrealBridgeRequest(JSON.stringify({
      protocolVersion: 2,
      requestId,
      command: "capabilities",
    }))).toMatchObject({ ok: false, reason: "unsupported_protocol" });

    expect(parseUnrealBridgeRequest(JSON.stringify({
      protocolVersion: 1,
      requestId: "not-a-uuid",
      command: "capabilities",
    }))).toMatchObject({ ok: false, reason: "invalid_request_id" });
  });

  it("rejects unsupported commands and extra fields", () => {
    expect(parseUnrealBridgeRequest(JSON.stringify({
      protocolVersion: 1,
      requestId,
      command: "run-shell",
      commandText: "do anything",
    }))).toMatchObject({ ok: false, reason: "unsupported_command" });

    expect(parseUnrealBridgeRequest(JSON.stringify({
      protocolVersion: 1,
      requestId,
      command: "capabilities",
      environment: { SECRET: "value" },
    }))).toMatchObject({ ok: false, reason: "invalid_request" });
  });

  it.each([
    "../Secrets/Project.uproject",
    "/Users/test/Project.uproject",
    "C:/Users/test/Project.uproject",
    "Games\\..\\Secrets\\Project.uproject",
    "Games/./Project.uproject",
    "Games//Project.uproject",
    "Games/Project.txt",
    "Games/Project.uproject\n",
    "Games/Project.uproject:stream",
    "CON/Project.uproject",
    "Games/Bad./Project.uproject",
    "Games/Bad /Project.uproject",
  ])("rejects unsafe project path %s", (projectPath) => {
    expect(parseUnrealBridgeRequest(JSON.stringify({
      protocolVersion: 1,
      requestId,
      command: "discover-project",
      projectPath,
    }))).toMatchObject({ ok: false, reason: "invalid_project_path" });
  });
});
