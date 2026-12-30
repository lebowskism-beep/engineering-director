import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createWorkspaceForUser,
  WorkspaceProvisioningError,
} from "./workspace-provisioning.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const userSubject = "neon-user-subject-123";
const requestKey = "workspace-create-request-1";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const repositoryUrl = "https://github.com/example/project";
const payloadHash = createHash("sha256")
  .update(JSON.stringify({ repositoryUrl }), "utf8")
  .digest("hex");
const input = {
  tenantId,
  userSubject,
  requestKey,
  repository: "https://github.com/example/project.git",
};

function createClient(
  responses: Array<{ rows?: unknown[]; rowCount?: number | null }>,
  failOnQueryIncludes?: string,
) {
  const queue = [...responses];
  let reservedPayloadHash: unknown;
  const query = vi.fn(async (queryText: string, values?: unknown[]) => {
    if (queryText.includes("INSERT INTO app.workspace_creation_requests")) {
      reservedPayloadHash = values?.[3];
    }
    if (failOnQueryIncludes && queryText.includes(failOnQueryIncludes)) {
      throw new Error("audit write failed");
    }
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected query: ${queryText}`);
    const rows = (next.rows ?? []).map((row) => {
      if (
        typeof row === "object" &&
        row !== null &&
        "payloadHash" in row &&
        row.payloadHash === "__RESERVED_PAYLOAD_HASH__"
      ) {
        return { ...row, payloadHash: reservedPayloadHash };
      }
      return row;
    });
    return { rows, rowCount: next.rowCount ?? 0 };
  });
  return {
    query,
    asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient,
  };
}

function ownerMembership() {
  return { rows: [{ tenantId, userSubject, role: "owner" }], rowCount: 1 };
}

describe("tenant-scoped workspace provisioning", () => {
  it("creates a canonical GitHub workspace with idempotency and audit records", async () => {
    const { query, asClient } = createClient([
      ownerMembership(),
      { rows: [{ request_key: requestKey }], rowCount: 1 },
      {
        rows: [{
          payloadHash: "__RESERVED_PAYLOAD_HASH__",
          status: "pending",
          workspaceId: null,
          repositoryUrl: null,
          workspaceStatus: null,
        }],
        rowCount: 1,
      },
      { rows: [], rowCount: 1 },
      { rows: [{ workspace_id: workspaceId }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);

    const result = await createWorkspaceForUser(asClient, input);
    expect(result).toEqual({
      tenantId,
      workspaceId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      repositoryUrl,
      status: "active",
      created: true,
    });
    expect(query).toHaveBeenCalledTimes(6);
    expect(query.mock.calls[0]?.[0]).toContain("FOR SHARE OF membership, tenant");
    expect(query.mock.calls[1]?.[0]).toContain("ON CONFLICT (tenant_id, user_subject, request_key) DO NOTHING");
    expect(query.mock.calls[1]?.[1]?.[3]).toBe(payloadHash);
    expect(query.mock.calls[2]?.[0]).toContain("FOR UPDATE OF r");
    expect(query.mock.calls[3]?.[0]).toContain("INSERT INTO app.workspaces");
    expect(query.mock.calls[3]?.[1]?.[3]).toBe(repositoryUrl);
    expect(query.mock.calls[4]?.[0]).toContain("status = 'completed'");
    expect(query.mock.calls[5]?.[0]).toContain("'workspace.created'");
  });

  it("returns the existing workspace on an idempotent replay", async () => {
    const { query, asClient } = createClient([
      ownerMembership(),
      { rows: [], rowCount: 0 },
      {
        rows: [{
          payloadHash: "__RESERVED_PAYLOAD_HASH__",
          status: "completed",
          workspaceId,
          repositoryUrl,
          workspaceStatus: "active",
        }],
        rowCount: 1,
      },
    ]);

    await expect(createWorkspaceForUser(asClient, input)).resolves.toEqual({
      tenantId,
      workspaceId,
      repositoryUrl,
      status: "active",
      created: false,
    });
    expect(query).toHaveBeenCalledTimes(3);
  });

  it("rejects an idempotency key reused for a different repository", async () => {
    const { asClient } = createClient([
      ownerMembership(),
      { rows: [], rowCount: 0 },
      {
        rows: [{
          payloadHash: "f".repeat(64),
          status: "completed",
          workspaceId,
          repositoryUrl,
          workspaceStatus: "active",
        }],
        rowCount: 1,
      },
    ]);

    await expect(
      createWorkspaceForUser(asClient, { ...input, repository: "example/another-project" }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
  });

  it("does not allow viewers or non-members to create workspaces", async () => {
    const viewer = createClient([
      { rows: [{ tenantId, userSubject, role: "viewer" }], rowCount: 1 },
    ]);
    await expect(createWorkspaceForUser(viewer.asClient, input)).rejects.toMatchObject({
      code: "not_authorized",
    });
    expect(viewer.query).toHaveBeenCalledTimes(1);

    const nonMember = createClient([{ rows: [], rowCount: 0 }]);
    await expect(createWorkspaceForUser(nonMember.asClient, input)).rejects.toMatchObject({
      code: "not_authorized",
    });
    expect(nonMember.query).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid tenant IDs and repository targets before database access", async () => {
    const { query, asClient } = createClient([]);
    await expect(
      createWorkspaceForUser(asClient, { ...input, tenantId: "not-a-uuid" }),
    ).rejects.toBeInstanceOf(WorkspaceProvisioningError);
    await expect(
      createWorkspaceForUser(asClient, { ...input, repository: "https://evil.example/a/b" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(query).not.toHaveBeenCalled();
  });

  it("fails closed on a committed incomplete workspace reservation", async () => {
    const { asClient } = createClient([
      ownerMembership(),
      { rows: [], rowCount: 0 },
      {
        rows: [{
          payloadHash: "__RESERVED_PAYLOAD_HASH__",
          status: "pending",
          workspaceId: null,
          repositoryUrl: null,
          workspaceStatus: null,
        }],
        rowCount: 1,
      },
    ]);

    await expect(createWorkspaceForUser(asClient, input)).rejects.toMatchObject({
      code: "workspace_creation_incomplete",
    });
  });

  it("does not report success when the workspace audit write fails", async () => {
    const { query, asClient } = createClient([
      ownerMembership(),
      { rows: [{ request_key: requestKey }], rowCount: 1 },
      {
        rows: [{
          payloadHash: "__RESERVED_PAYLOAD_HASH__",
          status: "pending",
          workspaceId: null,
          repositoryUrl: null,
          workspaceStatus: null,
        }],
        rowCount: 1,
      },
      { rows: [], rowCount: 1 },
      { rows: [{ workspace_id: workspaceId }], rowCount: 1 },
    ], "workspace.created");

    await expect(createWorkspaceForUser(asClient, input)).rejects.toThrow("audit write failed");
    expect(query).toHaveBeenCalledTimes(6);
  });
});
