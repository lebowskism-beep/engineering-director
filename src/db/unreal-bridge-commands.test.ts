import { describe, expect, it, vi } from "vitest";
import {
  cancelUnrealBridgeCommand,
  claimUnrealBridgeCommand,
  enqueueUnrealBridgeDiscoveryCommand,
  finishUnrealBridgeCommand,
  listUnrealBridgeCommands,
} from "./unreal-bridge-commands.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const deviceId = "20000000-0000-4000-8000-000000000002";
const projectId = "30000000-0000-4000-8000-000000000003";
const grantId = "40000000-0000-4000-8000-000000000004";
const commandId = "50000000-0000-4000-8000-000000000005";

function clientWith(results: Array<{ rows: unknown[]; rowCount: number }>) {
  const query = vi.fn();
  for (const result of results) query.mockResolvedValueOnce(result);
  return { query, value: { query, release: vi.fn() } as unknown as DatabaseTransactionClient };
}

describe("Unreal bridge durable command queue", () => {
  it("enqueues only an active read-only discovery grant within the owner/admin scope", async () => {
    const db = clientWith([
      { rows: [{ id: projectId }], rowCount: 1 },
      { rows: [{ count: 0 }], rowCount: 1 },
      { rows: [{ id: commandId }], rowCount: 1 },
    ]);
    await expect(enqueueUnrealBridgeDiscoveryCommand(db.value, {
      tenantId, deviceId, projectId, grantId, commandId,
      requestedBySubject: "owner-subject",
      expiresAt: Date.now() + 60_000,
    })).resolves.toBe(commandId);
    expect(db.query).toHaveBeenCalledTimes(3);
    expect(db.query.mock.calls[0]?.[0]).toContain("membership.role IN ('owner', 'admin')");
    expect(db.query.mock.calls[0]?.[0]).toContain("grant_record.capability = 'project:discover'");
    expect(db.query.mock.calls[0]?.[0]).toContain("FOR UPDATE OF project, device, tenant, membership, grant_record");
    expect(db.query.mock.calls[1]?.[0]).toContain("count(*)");
    expect(db.query.mock.calls[2]?.[0]).toContain("requested_by_subject");
    expect(db.query.mock.calls[2]?.[1]?.[5]).toBe("owner-subject");
  });

  it("refuses to exceed the per-device active command limit", async () => {
    const db = clientWith([
      { rows: [{ id: projectId }], rowCount: 1 },
      { rows: [{ count: 10 }], rowCount: 1 },
    ]);
    await expect(enqueueUnrealBridgeDiscoveryCommand(db.value, {
      tenantId, deviceId, projectId, grantId, commandId,
      requestedBySubject: "owner-subject",
      expiresAt: Date.now() + 60_000,
    })).resolves.toBeNull();
    expect(db.query).toHaveBeenCalledTimes(2);
  });

  it("accepts PostgreSQL numeric-string active counts", async () => {
    const db = clientWith([
      { rows: [{ id: projectId }], rowCount: 1 },
      { rows: [{ count: "0" }], rowCount: 1 },
      { rows: [{ id: commandId }], rowCount: 1 },
    ]);
    await expect(enqueueUnrealBridgeDiscoveryCommand(db.value, {
      tenantId, deviceId, projectId, grantId, commandId,
      requestedBySubject: "owner-subject",
      expiresAt: Date.now() + 60_000,
    })).resolves.toBe(commandId);
    expect(db.query).toHaveBeenCalledTimes(3);
  });

  it("fails closed on malformed, negative, or unsafe active command counts", async () => {
    for (const count of ["not-a-number", "-1", "9007199254740992"]) {
      const db = clientWith([
        { rows: [{ id: projectId }], rowCount: 1 },
        { rows: [{ count }], rowCount: 1 },
      ]);
      await expect(enqueueUnrealBridgeDiscoveryCommand(db.value, {
        tenantId, deviceId, projectId, grantId, commandId,
        requestedBySubject: "owner-subject",
        expiresAt: Date.now() + 60_000,
      })).resolves.toBeNull();
      expect(db.query).toHaveBeenCalledTimes(2);
    }
  });

  it("does not enqueue when project, device, membership or grant scope is inactive", async () => {
    const db = clientWith([{ rows: [], rowCount: 0 }]);
    await expect(enqueueUnrealBridgeDiscoveryCommand(db.value, {
      tenantId, deviceId, projectId, grantId, commandId,
      requestedBySubject: "member-subject",
      expiresAt: Date.now() + 60_000,
    })).resolves.toBeNull();
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed identifiers and excessive expiry before querying", async () => {
    const db = clientWith([]);
    await expect(enqueueUnrealBridgeDiscoveryCommand(db.value, {
      tenantId, deviceId: "bad", projectId, grantId, commandId,
      requestedBySubject: "owner", expiresAt: Date.now() + 60_000,
    })).rejects.toThrow("input is invalid");
    await expect(enqueueUnrealBridgeDiscoveryCommand(db.value, {
      tenantId, deviceId, projectId, grantId, commandId,
      requestedBySubject: "owner", expiresAt: Date.now() + 11 * 60_000,
    })).rejects.toThrow("input is invalid");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("claims at most one live command with a bounded lease and retry count", async () => {
    const db = clientWith([
      { rows: [], rowCount: 0 },
      { rows: [], rowCount: 0 },
      { rows: [{
        commandId, projectId, grantId, operation: "project:discover",
        expiresAt: "1800000000000", attempt: 2,
      }], rowCount: 1 },
    ]);
    await expect(claimUnrealBridgeCommand(db.value, tenantId, deviceId)).resolves.toEqual({
      commandId, projectId, grantId, operation: "project:discover",
      expiresAt: 1_800_000_000_000, attempt: 2,
    });
    expect(db.query).toHaveBeenCalledTimes(3);
    expect(db.query.mock.calls[1]?.[0]).toContain("attempts >= 5");
    expect(db.query.mock.calls[2]?.[0]).toContain("FOR UPDATE OF command, project, device, tenant, grant_record, membership SKIP LOCKED");
    expect(db.query.mock.calls[2]?.[0]).toContain("grant_record.status = 'active'");
    expect(db.query.mock.calls[2]?.[0]).toContain("command.attempts < 5");
  });

  it("returns null when no command is available", async () => {
    const db = clientWith([{ rows: [], rowCount: 0 }, { rows: [], rowCount: 0 }, { rows: [], rowCount: 0 }]);
    await expect(claimUnrealBridgeCommand(db.value, tenantId, deviceId)).resolves.toBeNull();
  });

  it("rejects oversized leases and malformed device scope", async () => {
    const db = clientWith([]);
    await expect(claimUnrealBridgeCommand(db.value, tenantId, "bad")).rejects.toThrow("scope or lease is invalid");
    await expect(claimUnrealBridgeCommand(db.value, tenantId, deviceId, 60_001)).rejects.toThrow("scope or lease is invalid");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("cancels only pending or claimed commands under owner/admin membership", async () => {
    const db = clientWith([{ rows: [{ id: commandId }], rowCount: 1 }]);
    await expect(cancelUnrealBridgeCommand(db.value, tenantId, commandId, "owner-subject")).resolves.toBe(true);
    expect(db.query.mock.calls[0]?.[0]).toContain("membership.role IN ('owner', 'admin')");
    expect(db.query.mock.calls[0]?.[0]).toContain("state IN ('pending', 'claimed')");
    expect(db.query.mock.calls[0]?.[0]).toContain("cancelled_by_subject = $3");
    expect(db.query.mock.calls[0]?.[1]?.[2]).toBe("owner-subject");
  });

  it("returns false when cancellation is unauthorized or command is already terminal", async () => {
    const db = clientWith([{ rows: [], rowCount: 0 }]);
    await expect(cancelUnrealBridgeCommand(db.value, tenantId, commandId, "member")).resolves.toBe(false);
  });

  it("finishes only a live leased command while the exact grant remains active", async () => {
    const db = clientWith([{ rows: [{ id: commandId }], rowCount: 1 }]);
    await expect(finishUnrealBridgeCommand(db.value, tenantId, deviceId, commandId, projectId, grantId, {
      ok: true, result: { projectName: "My Game", fileCount: 12 },
    })).resolves.toBe(true);
    expect(db.query.mock.calls[0]?.[0]).toContain("command.lease_expires_at > now()");
    expect(db.query.mock.calls[0]?.[0]).toContain("command.expires_at > now()");
    expect(db.query.mock.calls[0]?.[0]).toContain("grant_record.id = command.grant_id");
    expect(db.query.mock.calls[0]?.[0]).toContain("grant_record.status = 'active'");
    expect(db.query.mock.calls[0]?.[0]).toContain("command.state = 'claimed'");
    expect(db.query.mock.calls[0]?.[0]).toContain("command.project_id = $4::uuid");
    expect(db.query.mock.calls[0]?.[0]).toContain("command.grant_id = $5::uuid");
  });

  it("rejects oversized results and malformed failure codes before querying", async () => {
    const db = clientWith([]);
    await expect(finishUnrealBridgeCommand(db.value, tenantId, deviceId, commandId, projectId, grantId, {
      ok: true, result: { payload: "x".repeat(65 * 1024) },
    })).rejects.toThrow("size limit");
    await expect(finishUnrealBridgeCommand(db.value, tenantId, deviceId, commandId, projectId, grantId, {
      ok: false, failureCode: "Bad failure!",
    })).rejects.toThrow("failure code is invalid");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("fails closed for malformed completion scope", async () => {
    const db = clientWith([]);
    await expect(finishUnrealBridgeCommand(db.value, "bad", deviceId, commandId, projectId, grantId, {
      ok: false, failureCode: "read_failed",
    })).rejects.toThrow("completion scope is invalid");
    expect(db.query).not.toHaveBeenCalled();
  });
  it("lists bounded owner/admin command history with metadata-only results", async () => {
    const db = clientWith([
      { rows: [{ user_subject: "owner-subject" }], rowCount: 1 },
      {
      rows: [{
        id: commandId,
        device_id: deviceId,
        project_id: projectId,
        grant_id: grantId,
        operation: "project:discover",
        state: "completed",
        created_at_ms: "1800000000000",
        expires_at_ms: "1800000120000",
        finished_at_ms: "1800000005000",
        attempt: 1,
        result: {
          displayName: "My Game",
          fileVersion: 3,
          engineAssociation: "5.4",
          moduleNames: ["Game"],
          pluginNames: ["Niagara"],
          localProjectLinked: true,
          descriptorValidated: true,
          metadataOnly: true,
        },
        failure_code: null,
        requested_by_subject: "owner-subject",
        cancelled_by_subject: null,
      }],
      rowCount: 1,
    }]);
    const commands = await listUnrealBridgeCommands(
      db.value, tenantId, "owner-subject", projectId, 10,
    );
    expect(commands).toEqual([expect.objectContaining({
      commandId, deviceId, projectId, grantId,
      state: "completed",
      createdAt: 1_800_000_000_000,
      expiresAt: 1_800_000_120_000,
      finishedAt: 1_800_000_005_000,
      result: expect.objectContaining({ moduleNames: ["Game"], metadataOnly: true }),
      requestedBySubject: "owner-subject",
      cancelledBySubject: null,
    })]);
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(db.query.mock.calls[0]?.[0]).toContain("FOR SHARE OF membership, tenant");
    expect(db.query.mock.calls[1]?.[1]).toEqual([tenantId, "owner-subject", projectId, 10]);
  });

  it("does not reveal command history to a non-owner/admin member", async () => {
    const db = clientWith([{ rows: [], rowCount: 0 }]);
    await expect(listUnrealBridgeCommands(db.value, tenantId, "member-subject"))
      .resolves.toBeNull();
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid command history filters", async () => {
    const db = clientWith([]);
    await expect(listUnrealBridgeCommands(db.value, "bad", "owner-subject"))
      .rejects.toThrow("history scope is invalid");
    await expect(listUnrealBridgeCommands(db.value, tenantId, "owner-subject", "bad"))
      .rejects.toThrow("history scope is invalid");
    await expect(listUnrealBridgeCommands(db.value, tenantId, "owner-subject", undefined, 51))
      .rejects.toThrow("history scope is invalid");
  });

});
