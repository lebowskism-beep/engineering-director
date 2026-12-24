import { describe, expect, it, vi } from "vitest";
import {
  claimOperation,
  completeOperation,
  OperationClaimError,
  renewOperationLease,
  type ClaimOperationInput,
} from "./operations.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "30000000-0000-4000-8000-000000000003";
const approvalId = "60000000-0000-4000-8000-000000000006";
const userSubject = "managed-auth-subject-a";
const payloadHash = "a".repeat(64);

const input: ClaimOperationInput = {
  tenantId,
  workspaceId,
  userSubject,
  sessionId: "50000000-0000-4000-8000-000000000005",
  operationKey: "operation-key-1",
  payloadHash,
  kind: "install_dependencies",
  approvalId,
};

type QueryResponse = { rows: unknown[]; rowCount: number | null };

function createClient(responses: QueryResponse[] = []) {
  const query = vi.fn(async (_sql: string, _values?: unknown[]) =>
    responses.shift() ?? { rows: [], rowCount: 0 },
  );
  return {
    query,
    release: vi.fn(),
  } as unknown as DatabaseTransactionClient & { query: typeof query };
}

function successfulClaimResponses(): QueryResponse[] {
  return [
    { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
    { rows: [{ status: "active", activeOperationId: null, leaseValid: null }], rowCount: 1 },
    { rows: [], rowCount: 0 },
    { rows: [{ id: approvalId }], rowCount: 1 },
    { rows: [{ fencingToken: "1", leaseExpiresAt: "2026-12-22 19:00:00+00" }], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 },
  ];
}

describe("claimOperation", () => {
  it("atomically claims a workspace with a new fencing token", async () => {
    const client = createClient(successfulClaimResponses());

    const result = await claimOperation(client, input);

    expect(result).toMatchObject({
      status: "claimed",
      fencingToken: "1",
      leaseExpiresAt: "2026-12-22 19:00:00+00",
    });
    if (result.status !== "claimed") throw new Error("expected claimed result");

    expect(client.query).toHaveBeenCalledTimes(7);
    expect(client.query.mock.calls[0]?.[0]).toContain("FOR SHARE OF membership, tenant");
    expect(client.query.mock.calls[1]?.[0]).toContain("FOR UPDATE");
    expect(client.query.mock.calls[3]?.[0]).toContain("decision = 'approved'");
    expect(client.query.mock.calls[3]?.[0]).toContain("requested_by_subject = $5");
    expect(client.query.mock.calls[3]?.[1]).toEqual([tenantId, workspaceId, approvalId, payloadHash, userSubject]);
    expect(client.query.mock.calls[4]?.[0]).toContain("next_fencing_token = next_fencing_token + 1");
    expect(client.query.mock.calls[5]?.[0]).toContain("INSERT INTO app.operations");
    expect(client.query.mock.calls[6]?.[0]).toContain("INSERT INTO app.audit_events");
    expect(client.query.mock.calls[5]?.[1]).toEqual([
      result.operationId,
      tenantId,
      workspaceId,
      input.sessionId,
      userSubject,
      input.operationKey,
      payloadHash,
      input.kind,
      approvalId,
      "1",
    ]);
  });

  it("claims bounded workspace file mutations without a separate approval record", async () => {
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      { rows: [{ status: "active", activeOperationId: null, leaseValid: null }], rowCount: 1 },
      { rows: [], rowCount: 0 },
      { rows: [{ fencingToken: "2", leaseExpiresAt: "2026-12-22 19:00:00+00" }], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);

    const result = await claimOperation(client, {
      ...input,
      kind: "write_workspace_file",
      approvalId: null,
    });
    expect(result).toMatchObject({ status: "claimed", fencingToken: "2" });
    expect(client.query).toHaveBeenCalledTimes(6);
    expect(client.query.mock.calls[3]?.[0]).toContain("next_fencing_token");
    expect(client.query.mock.calls[4]?.[0]).toContain("INSERT INTO app.operations");
    expect(client.query.mock.calls[4]?.[1]?.[8]).toBeNull();
  });

  it("claims the dedicated workspace restore operation after the Eve tool approval gate", async () => {
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      { rows: [{ status: "active", activeOperationId: null, leaseValid: null }], rowCount: 1 },
      { rows: [], rowCount: 0 },
      { rows: [{ fencingToken: "3", leaseExpiresAt: "2026-12-22 19:00:00+00" }], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);

    const result = await claimOperation(client, {
      ...input,
      kind: "workspace_restore",
      approvalId: null,
    });

    expect(result).toMatchObject({ status: "claimed", fencingToken: "3" });
    expect(client.query).toHaveBeenCalledTimes(6);
    expect(client.query.mock.calls[4]?.[1]?.[7]).toBe("workspace_restore");
    expect(client.query.mock.calls[4]?.[1]?.[8]).toBeNull();
  });

  it("still requires approval for dependency-bearing operations", async () => {
    const client = createClient([]);
    await expect(claimOperation(client, {
      ...input,
      kind: "install_npm_dependencies",
      approvalId: null,
    })).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.query).not.toHaveBeenCalled();
  });

  it("rejects viewers before attempting a workspace claim", async () => {
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "viewer" }], rowCount: 1 },
    ]);

    await expect(claimOperation(client, input)).rejects.toMatchObject({
      code: "not_authorized",
    });
    expect(client.query).toHaveBeenCalledOnce();
  });

  it("rejects reuse of an idempotency key with a different payload", async () => {
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      { rows: [{ status: "active", activeOperationId: null, leaseValid: null }], rowCount: 1 },
      {
        rows: [{
          id: "70000000-0000-4000-8000-000000000007",
          payloadHash: "b".repeat(64),
          status: "pending",
          approvalId,
        }],
        rowCount: 1,
      },
    ]);

    await expect(claimOperation(client, input)).rejects.toMatchObject({
      code: "idempotency_conflict",
    });
    expect(client.query).toHaveBeenCalledTimes(3);
  });

  it("rejects an idempotency replay from a different actor or session", async () => {
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      { rows: [{ status: "active", activeOperationId: null, leaseValid: null }], rowCount: 1 },
      {
        rows: [{
          id: "70000000-0000-4000-8000-000000000007",
          payloadHash,
          status: "pending",
          approvalId,
          kind: input.kind,
          sessionId: input.sessionId,
          initiatedBySubject: "different-user",
        }],
        rowCount: 1,
      },
    ]);

    await expect(claimOperation(client, input)).rejects.toMatchObject({
      code: "idempotency_conflict",
    });
    expect(client.query).toHaveBeenCalledTimes(3);
  });

  it("returns busy when another operation owns a live workspace lease", async () => {
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      {
        rows: [{
          status: "active",
          activeOperationId: "70000000-0000-4000-8000-000000000007",
          leaseValid: true,
        }],
        rowCount: 1,
      },
      { rows: [], rowCount: 0 },
    ]);

    await expect(claimOperation(client, input)).resolves.toEqual({ status: "workspace_busy" });
  });

  it("quarantines an expired lease instead of silently reassigning the writer", async () => {
    const expiredOperationId = "70000000-0000-4000-8000-000000000007";
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      {
        rows: [{ status: "active", activeOperationId: expiredOperationId, leaseValid: false }],
        rowCount: 1,
      },
      { rows: [], rowCount: 0 },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);

    await expect(claimOperation(client, input)).resolves.toEqual({
      status: "needs_reconciliation",
      operationId: expiredOperationId,
    });
    expect(client.query.mock.calls[3]?.[0]).toContain("needs_reconciliation");
    expect(client.query.mock.calls[4]?.[0]).toContain("status = 'quarantined'");
    expect(client.query.mock.calls[5]?.[0]).toContain("workspace.quarantined");
  });

  it("returns already_running without handing a second worker the fencing token", async () => {
    const operationId = "70000000-0000-4000-8000-000000000007";
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      {
        rows: [{ status: "active", activeOperationId: operationId, leaseValid: true }],
        rowCount: 1,
      },
      {
        rows: [{
          id: operationId,
          payloadHash,
          status: "running",
          approvalId,
          kind: input.kind,
          sessionId: input.sessionId,
          initiatedBySubject: userSubject,
        }],
        rowCount: 1,
      },
    ]);

    await expect(claimOperation(client, input)).resolves.toEqual({
      status: "already_running",
      operationId,
    });
  });

  it("requires an unexpired approval for the exact payload", async () => {
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      { rows: [{ status: "active", activeOperationId: null, leaseValid: null }], rowCount: 1 },
      { rows: [], rowCount: 0 },
      { rows: [], rowCount: 0 },
    ]);

    await expect(claimOperation(client, input)).rejects.toMatchObject({
      code: "approval_not_valid",
    });
  });

  it("returns a completed operation on an idempotent replay", async () => {
    const operationId = "70000000-0000-4000-8000-000000000007";
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      { rows: [{ status: "active", activeOperationId: null, leaseValid: null }], rowCount: 1 },
      {
        rows: [{
          id: operationId,
          payloadHash,
          status: "succeeded",
          approvalId,
          kind: input.kind,
          sessionId: input.sessionId,
          initiatedBySubject: userSubject,
        }],
        rowCount: 1,
      },
    ]);

    await expect(claimOperation(client, input)).resolves.toEqual({
      status: "terminal",
      operationId,
      terminalStatus: "succeeded",
    });
  });

  it("returns the stored result reference on a successful idempotent replay", async () => {
    const operationId = "70000000-0000-4000-8000-000000000007";
    const resultRef = { path: "src/index.ts", sha256: "b".repeat(64) };
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
      { rows: [{ status: "active", activeOperationId: null, leaseValid: null }], rowCount: 1 },
      {
        rows: [{
          id: operationId,
          payloadHash,
          status: "succeeded",
          approvalId: null,
          resultRef,
          kind: "write_workspace_file",
          sessionId: input.sessionId,
          initiatedBySubject: userSubject,
        }],
        rowCount: 1,
      },
    ]);

    await expect(claimOperation(client, {
      ...input,
      kind: "write_workspace_file",
      approvalId: null,
    })).resolves.toEqual({
      status: "terminal",
      operationId,
      terminalStatus: "succeeded",
      resultRef,
    });
  });

  it("rejects invalid operation input before touching the database", async () => {
    const client = createClient();

    await expect(
      claimOperation(client, { ...input, payloadHash: "not-a-hash" }),
    ).rejects.toBeInstanceOf(OperationClaimError);
    expect(client.query).not.toHaveBeenCalled();
  });
});


const fenceInput = {
  tenantId,
  workspaceId,
  userSubject,
  operationId: "70000000-0000-4000-8000-000000000007",
  fencingToken: "1",
};

function activeFenceResponses() {
  return [
    { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
    {
      rows: [{
        status: "active",
        activeOperationId: fenceInput.operationId,
        leaseValid: true,
      }],
      rowCount: 1,
    },
    {
      rows: [{ status: "running", fencingToken: "1", sessionId: input.sessionId, initiatedBySubject: userSubject }],
      rowCount: 1,
    },
  ];
}

describe("operation lease lifecycle", () => {
  it("renews only the current live fencing token", async () => {
    const client = createClient([
      ...activeFenceResponses(),
      { rows: [{ leaseExpiresAt: "2026-12-22 19:05:00+00" }], rowCount: 1 },
    ]);

    await expect(renewOperationLease(client, fenceInput)).resolves.toEqual({
      status: "renewed",
      leaseExpiresAt: "2026-12-22 19:05:00+00",
    });
    expect(client.query.mock.calls[3]?.[0]).toContain("lease_expires_at = now()");
  });

  it("rejects stale fencing tokens without changing workspace state", async () => {
    const responses = activeFenceResponses();
    responses[2] = {
      rows: [{ status: "running", fencingToken: "2", sessionId: input.sessionId, initiatedBySubject: userSubject }],
      rowCount: 1,
    };
    const client = createClient(responses);

    await expect(renewOperationLease(client, fenceInput)).resolves.toEqual({
      status: "stale_fence",
    });
    expect(client.query).toHaveBeenCalledTimes(3);
  });

  it("quarantines an operation whose lease expired before renewal", async () => {
    const responses = activeFenceResponses();
    responses[1] = {
      rows: [{
        status: "active",
        activeOperationId: fenceInput.operationId,
        leaseValid: false,
      }],
      rowCount: 1,
    };
    responses.push(
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
    );
    const client = createClient(responses);

    await expect(renewOperationLease(client, fenceInput)).resolves.toEqual({
      status: "needs_reconciliation",
      operationId: fenceInput.operationId,
    });
    expect(client.query.mock.calls[5]?.[0]).toContain("workspace.quarantined");
  });

  it("completes the operation, releases the workspace, finalizes quota, and audits atomically", async () => {
    const client = createClient([
      ...activeFenceResponses(),
      { rows: [{ id: fenceInput.operationId }], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);

    await expect(
      completeOperation(client, {
        ...fenceInput,
        outcome: "succeeded",
        resultRef: { artifactId: "artifact-123" },
      }),
    ).resolves.toEqual({
      status: "completed",
      operationId: fenceInput.operationId,
      terminalStatus: "succeeded",
    });

    expect(client.query).toHaveBeenCalledTimes(7);
    expect(client.query.mock.calls[3]?.[0]).toContain("completed_at = now()");
    expect(client.query.mock.calls[4]?.[0]).toContain("active_operation_id = NULL");
    expect(client.query.mock.calls[4]?.[0]).toContain("revision = revision + CASE WHEN EXISTS");
    expect(client.query.mock.calls[4]?.[0]).toContain("'write_workspace_file'");
    expect(client.query.mock.calls[4]?.[0]).toContain("'stage_repository_file'");
    expect(client.query.mock.calls[4]?.[0]).toContain("'workspace_restore'");
    expect(client.query.mock.calls[5]?.[0]).toContain("status = $3");
    expect(client.query.mock.calls[6]?.[0]).toContain("operation.completed");
  });

  it("returns an already-finalized result on a replay", async () => {
    const responses = activeFenceResponses();
    responses[2] = {
      rows: [{ status: "succeeded", fencingToken: "1", sessionId: input.sessionId, initiatedBySubject: userSubject }],
      rowCount: 1,
    };
    const client = createClient(responses);

    await expect(
      completeOperation(client, { ...fenceInput, outcome: "succeeded" }),
    ).resolves.toEqual({
      status: "terminal",
      operationId: fenceInput.operationId,
      terminalStatus: "succeeded",
    });
    expect(client.query).toHaveBeenCalledTimes(3);
  });

  it("does not let another tenant member renew or finalize the operation", async () => {
    const responses = activeFenceResponses();
    responses[2] = {
      rows: [{
        status: "running",
        fencingToken: "1",
        sessionId: input.sessionId,
        initiatedBySubject: "different-user",
      }],
      rowCount: 1,
    };
    const client = createClient(responses);

    await expect(renewOperationLease(client, fenceInput)).rejects.toMatchObject({
      code: "not_authorized",
    });
    expect(client.query).toHaveBeenCalledTimes(3);

    const finalizeResponses = activeFenceResponses();
    finalizeResponses[2] = {
      rows: [{
        status: "running",
        fencingToken: "1",
        sessionId: input.sessionId,
        initiatedBySubject: "different-user",
      }],
      rowCount: 1,
    };
    const finalizeClient = createClient(finalizeResponses);
    await expect(
      completeOperation(finalizeClient, { ...fenceInput, outcome: "succeeded" }),
    ).rejects.toMatchObject({ code: "not_authorized" });
    expect(finalizeClient.query).toHaveBeenCalledTimes(3);
  });

  it("does not complete an operation with a stale fence", async () => {
    const responses = activeFenceResponses();
    responses[2] = {
      rows: [{ status: "running", fencingToken: "2", sessionId: input.sessionId, initiatedBySubject: userSubject }],
      rowCount: 1,
    };
    const client = createClient(responses);

    await expect(
      completeOperation(client, { ...fenceInput, outcome: "succeeded" }),
    ).resolves.toEqual({ status: "stale_fence" });
    expect(client.query).toHaveBeenCalledTimes(3);
  });

  it("rejects oversized result references", async () => {
    const client = createClient([
      { rows: [{ tenantId, userSubject, role: "member" }], rowCount: 1 },
    ]);

    await expect(
      completeOperation(client, {
        ...fenceInput,
        outcome: "succeeded",
        resultRef: { value: "x".repeat(17_000) },
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.query).toHaveBeenCalledOnce();
  });
});
