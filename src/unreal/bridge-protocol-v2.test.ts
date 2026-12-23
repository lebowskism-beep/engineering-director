import { describe, expect, it } from "vitest";
import {
  MAX_UNREAL_BRIDGE_REQUEST_TTL_MS,
  parseUnrealBridgeV2Request,
} from "./bridge-protocol-v2.js";

const now = 1_800_000_000_000;
const base = {
  protocolVersion: 2,
  requestId: "2f8a7c30-3f12-4a8e-9b21-8e5a6c2d14f0",
  deviceId: "3f8a7c30-3f12-4a8e-9b21-8e5a6c2d14f0",
  issuedAt: now,
  expiresAt: now + 60_000,
  nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-",
};

describe("Unreal bridge protocol v2", () => {
  it("accepts a tenant-bound signed command polling envelope", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      command: "poll-commands",
      tenantId: "10000000-0000-4000-8000-000000000001",
    }), now)).toMatchObject({
      ok: true,
      request: { protocolVersion: 2, command: "poll-commands", tenantId: "10000000-0000-4000-8000-000000000001" },
    });
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base, command: "poll-commands", tenantId: "bad",
    }), now)).toMatchObject({ ok: false, reason: "invalid_identity" });
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base, command: "poll-commands", tenantId: "10000000-0000-4000-8000-000000000001", projectPath: "C:/private/Game",
    }), now)).toMatchObject({ ok: false, reason: "invalid_request" });
  });

  it("accepts a short-lived capabilities envelope", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      command: "capabilities",
    }), now)).toMatchObject({
      ok: true,
      request: { protocolVersion: 2, command: "capabilities" },
    });
  });

  it("accepts a bounded local project registration name without transmitting a path", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      command: "register-project",
      tenantId: "10000000-0000-4000-8000-000000000001",
      displayName: "My Unreal Game",
    }), now)).toMatchObject({
      ok: true,
      request: { command: "register-project", tenantId: "10000000-0000-4000-8000-000000000001", displayName: "My Unreal Game" },
    });
    for (const displayName of ["", " leading", "trailing ", "bad\u000aname", "x".repeat(161)]) {
      expect(parseUnrealBridgeV2Request(JSON.stringify({
        ...base,
        command: "register-project",
        tenantId: "10000000-0000-4000-8000-000000000001",
        displayName,
      }), now)).toMatchObject({ ok: false, reason: "invalid_request" });
    }
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      command: "register-project",
      tenantId: "10000000-0000-4000-8000-000000000001",
      displayName: "My Unreal Game",
      projectPath: "C:/Users/user/Game/Game.uproject",
    }), now)).toMatchObject({ ok: false, reason: "invalid_request" });
  });

  it("uses a registered project ID and explicit grant, never a remote path", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      projectId: "4f8a7c30-3f12-4a8e-9b21-8e5a6c2d14f0",
      grantId: "5f8a7c30-3f12-4a8e-9b21-8e5a6c2d14f0",
      command: "discover-registered-project",
    }), now)).toMatchObject({
      ok: true,
      request: { command: "discover-registered-project" },
    });
  });

  it("accepts only a bounded, metadata-only command result for a claimed project", () => {
    const request = {
      ...base,
      command: "report-command-result",
      commandId: "60000000-0000-4000-8000-000000000006",
      projectId: "30000000-0000-4000-8000-000000000003",
      grantId: "40000000-0000-4000-8000-000000000004",
      outcome: {
        status: "completed",
        report: {
          displayName: "My Game",
          fileVersion: 3,
          engineAssociation: "5.4",
          moduleNames: ["Game"],
          pluginNames: ["ModelingTools"],
          localProjectLinked: true,
          descriptorValidated: true,
          metadataOnly: true,
        },
      },
    };
    expect(parseUnrealBridgeV2Request(JSON.stringify(request), now)).toMatchObject({
      ok: true,
      request: { command: "report-command-result", commandId: request.commandId, outcome: request.outcome },
    });
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...request,
      outcome: { status: "failed", failureCode: "local_project_not_linked" },
    }), now)).toMatchObject({ ok: true, request: { outcome: { status: "failed" } } });
    for (const invalid of [
      { ...request, outcome: { status: "completed", report: { ...request.outcome.report, absolutePath: "C:/secret" } } },
      { ...request, outcome: { status: "completed", report: { ...request.outcome.report, metadataOnly: false } } },
      { ...request, outcome: { status: "failed", failureCode: "Shell failed" } },
    ]) {
      expect(parseUnrealBridgeV2Request(JSON.stringify(invalid), now)).toMatchObject({ ok: false });
    }
  });

  it("rejects expired requests", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      issuedAt: now - 60_000,
      expiresAt: now - 1,
      command: "capabilities",
    }), now)).toMatchObject({ ok: false, reason: "request_expired" });
  });

  it("rejects requests with excessive validity windows", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      expiresAt: now + MAX_UNREAL_BRIDGE_REQUEST_TTL_MS + 1,
      command: "capabilities",
    }), now)).toMatchObject({ ok: false, reason: "invalid_auth_envelope" });
  });

  it("rejects requests issued too far in the future", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      issuedAt: now + 30_001,
      expiresAt: now + 60_000,
      command: "capabilities",
    }), now)).toMatchObject({ ok: false, reason: "invalid_auth_envelope" });
  });

  it("rejects malformed identity, nonce, and missing grant identity", () => {
    for (const request of [
      { ...base, requestId: "bad", command: "capabilities" },
      { ...base, nonce: "short", command: "capabilities" },
      { ...base, projectId: "../project", grantId: "bad", command: "discover-registered-project" },
    ]) {
      expect(parseUnrealBridgeV2Request(JSON.stringify(request), now)).toMatchObject({ ok: false });
    }
  });

  it("rejects unknown commands and generic command execution fields", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      command: "run-shell",
      commandText: "whoami",
    }), now)).toMatchObject({ ok: false, reason: "unsupported_command" });
  });

  it("rejects unknown fields on known commands", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      command: "capabilities",
      executable: "cmd.exe",
    }), now)).toMatchObject({ ok: false, reason: "invalid_request" });
  });

  it("rejects invalid verification clock values", () => {
    expect(parseUnrealBridgeV2Request(JSON.stringify({
      ...base,
      command: "capabilities",
    }), Number.NaN)).toMatchObject({ ok: false, reason: "invalid_auth_envelope" });
  });
});
