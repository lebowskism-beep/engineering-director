import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "./transaction.js";
import {
  commitWorkspaceSnapshot,
  createWorkspaceSnapshotIntent,
  getLatestCommittedWorkspaceSnapshot,
  markWorkspaceSnapshotNeedsReconciliation,
  type CreateWorkspaceSnapshotIntentInput,
} from "./workspace-snapshots.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const operationId = "30000000-0000-4000-8000-000000000003";
const snapshotId = "40000000-0000-4000-8000-000000000004";
const userSubject = "managed-auth-subject-a";
const archiveSha256 = "a".repeat(64);
const manifestSha256 = "b".repeat(64);
const objectKey = `tenants/${tenantId}/workspaces/${workspaceId}/snapshots/${archiveSha256}.snapshot.gz`;

const createInput: CreateWorkspaceSnapshotIntentInput = {
  tenantId,
  workspaceId,
  userSubject,
  repository: "https://github.com/acme/engineering-director",
  operationId,
  workspaceRevision: 7,
  sourceCommit: null,
  archiveSha256,
  manifestSha256,
  byteCount: 1024,
  fileCount: 3,
};

function record(status: string = "pending") {
  return {
    id: snapshotId,
    tenantId,
    workspaceId,
    operationId,
    createdBySubject: userSubject,
    workspaceRevision: "7",
    sourceCommit: null,
    storageProvider: "neon_object_storage",
    bucketName: "engineering-workspaces",
    objectKey,
    archiveSha256,
    manifestSha256,
    byteCount: "1024",
    fileCount: 3,
    status,
  };
}

function createClient(responses: Array<{ rows?: unknown[]; rowCount?: number | null }>) {
  const queue = [...responses];
  const query = vi.fn<
    (_queryText: string, _values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>
  >(async (_queryText, _values) => {
    const next = queue.shift();
    if (!next) throw new Error("Unexpected database query.");
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? 0 };
  });
  return {
    client: { query, release: vi.fn() } as unknown as DatabaseTransactionClient,
    query,
  };
}

describe("workspace snapshot lifecycle repository", () => {
  it("creates a pending intent with a server-generated tenant-scoped object key", async () => {
    const { client, query } = createClient([
      { rows: [{ revision: "7", repositoryUrl: "https://github.com/acme/engineering-director", repositoryCommit: null, activeOperationId: operationId, leaseValid: true, status: "active", role: "owner" }] },
      { rows: [{ status: "running", kind: "workspace_snapshot", initiatedBySubject: userSubject }] },
      { rows: [] },
      { rows: [record()] },
      { rows: [], rowCount: 1 },
    ]);

    const result = await createWorkspaceSnapshotIntent(client, createInput);

    expect(result).toMatchObject({
      tenantId,
      workspaceId,
      operationId,
      createdBySubject: userSubject,
      objectKey,
      bucketName: "engineering-workspaces",
      storageProvider: "neon_object_storage",
      status: "pending",
    });
    expect(query.mock.calls[3]?.[1]).toEqual([
      expect.any(String), tenantId, workspaceId, operationId, userSubject, 7, null,
      "neon_object_storage", "engineering-workspaces", objectKey,
      archiveSha256, manifestSha256, 1024, 3,
    ]);
    expect(query.mock.calls[4]?.[0]).toContain("workspace.snapshot.pending");
  });

  it("replays the same snapshot intent without inserting another row", async () => {
    const { client, query } = createClient([
      { rows: [{ revision: "7", repositoryUrl: "https://github.com/acme/engineering-director", repositoryCommit: null, activeOperationId: operationId, leaseValid: true, status: "active", role: "owner" }] },
      { rows: [{ status: "running", kind: "workspace_snapshot", initiatedBySubject: userSubject }] },
      { rows: [record()] },
    ]);

    await expect(createWorkspaceSnapshotIntent(client, createInput)).resolves.toMatchObject({
      id: snapshotId,
      status: "pending",
    });
    expect(query).toHaveBeenCalledTimes(3);
  });

  it("rejects a stale workspace revision before creating an intent", async () => {
    const { client, query } = createClient([
      { rows: [{ revision: "8", repositoryUrl: "https://github.com/acme/engineering-director", repositoryCommit: null, activeOperationId: operationId, leaseValid: true, status: "active", role: "owner" }] },
    ]);
    await expect(createWorkspaceSnapshotIntent(client, createInput)).rejects.toThrow("revision changed");
    expect(query).toHaveBeenCalledOnce();
  });

  it("rejects viewers and operations that are not approved and running", async () => {
    const viewer = createClient([
      { rows: [{ revision: "7", repositoryUrl: "https://github.com/acme/engineering-director", repositoryCommit: null, activeOperationId: operationId, leaseValid: true, status: "active", role: "viewer" }] },
    ]);
    await expect(createWorkspaceSnapshotIntent(viewer.client, createInput)).rejects.toThrow("write access");

    const operation = createClient([
      { rows: [{ revision: "7", repositoryUrl: "https://github.com/acme/engineering-director", repositoryCommit: null, activeOperationId: operationId, leaseValid: true, status: "active", role: "owner" }] },
      { rows: [{ status: "pending", kind: "workspace_snapshot", initiatedBySubject: userSubject }] },
    ]);
    await expect(createWorkspaceSnapshotIntent(operation.client, createInput)).rejects.toThrow("running, approved");
  });

  it("rejects idempotency replay with different content", async () => {
    const { client } = createClient([
      { rows: [{ revision: "7", repositoryUrl: "https://github.com/acme/engineering-director", repositoryCommit: null, activeOperationId: operationId, leaseValid: true, status: "active", role: "owner" }] },
      { rows: [{ status: "running", kind: "workspace_snapshot", initiatedBySubject: userSubject }] },
      { rows: [{
        ...record(),
        archiveSha256: "c".repeat(64),
        objectKey: `tenants/${tenantId}/workspaces/${workspaceId}/snapshots/${"c".repeat(64)}.snapshot.gz`,
      }] },
    ]);
    await expect(createWorkspaceSnapshotIntent(client, createInput)).rejects.toThrow("different content");
  });

  it("commits only after the uploaded object digest and size are verified", async () => {
    const committed = record("committed");
    const { client, query } = createClient([
      { rows: [{ ...record(), currentWorkspaceRevision: "7", lastCheckpointId: null, activeOperationId: operationId, leaseValid: true, workspaceStatus: "active", memberRole: "owner", operationStatus: "running", operationInitiatedBySubject: userSubject }] },
      { rows: [committed], rowCount: 1 },
      { rows: [{ id: workspaceId }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);

    const result = await commitWorkspaceSnapshot(client, {
      tenantId, workspaceId, userSubject, snapshotId,
      verifiedArchiveSha256: archiveSha256,
      verifiedByteCount: 1024,
    });

    expect(result).toMatchObject({ snapshot: { status: "committed" }, isLatestCheckpoint: true });
    expect(query.mock.calls[1]?.[0]).toContain("status = 'committed'");
    expect(query.mock.calls[2]?.[0]).toContain("last_checkpoint_id");
    expect(query.mock.calls[3]?.[0]).toContain("workspace.snapshot.committed");
  });

  it("refuses a digest mismatch and refuses another member committing the snapshot", async () => {
    const mismatch = createClient([
      { rows: [{ ...record(), currentWorkspaceRevision: "7", lastCheckpointId: null, activeOperationId: operationId, leaseValid: true, workspaceStatus: "active", memberRole: "owner", operationStatus: "running", operationInitiatedBySubject: userSubject }] },
    ]);
    await expect(commitWorkspaceSnapshot(mismatch.client, {
      tenantId, workspaceId, userSubject, snapshotId,
      verifiedArchiveSha256: "c".repeat(64),
      verifiedByteCount: 1024,
    })).rejects.toThrow("integrity check");

    const otherMember = createClient([
      { rows: [{ ...record(), createdBySubject: "another-member", currentWorkspaceRevision: "7", lastCheckpointId: null, activeOperationId: operationId, leaseValid: true, workspaceStatus: "active", memberRole: "owner", operationStatus: "running", operationInitiatedBySubject: userSubject }] },
    ]);
    await expect(commitWorkspaceSnapshot(otherMember.client, {
      tenantId, workspaceId, userSubject, snapshotId,
      verifiedArchiveSha256: archiveSha256,
      verifiedByteCount: 1024,
    })).rejects.toThrow("write access");
  });

  it("marks an uncertain pending upload for reconciliation", async () => {
    const { client, query } = createClient([
      { rows: [{ id: snapshotId }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);
    await expect(markWorkspaceSnapshotNeedsReconciliation(client, {
      tenantId, workspaceId, userSubject, snapshotId, errorCode: "upload_timeout",
    })).resolves.toBeUndefined();
    expect(query.mock.calls[0]?.[0]).toContain("status = 'needs_reconciliation'");
    expect(query.mock.calls[0]?.[1]).toEqual([tenantId, workspaceId, snapshotId, userSubject, "upload_timeout"]);
    expect(query.mock.calls[1]?.[0]).toContain("workspace.snapshot.needs_reconciliation");
  });
});

describe("latest committed workspace checkpoint lookup", () => {
  it("returns only the committed checkpoint owned by the selected tenant workspace", async () => {
    const { client, query } = createClient([{
      rows: [{
        ...record("committed"),
        repository: "https://github.com/acme/engineering-director",
        currentWorkspaceRevision: "8",
        activeOperationId: null,
        leaseValid: null,
        workspaceStatus: "active",
        memberRole: "owner",
      }],
    }]);

    const result = await getLatestCommittedWorkspaceSnapshot(client, {
      tenantId, workspaceId, userSubject,
    });

    expect(result).toMatchObject({
      repository: "acme/engineering-director",
      currentWorkspaceRevision: 8,
      snapshot: { id: snapshotId, status: "committed", workspaceRevision: 7 },
    });
    expect(query.mock.calls[0]?.[0]).toContain("workspace.last_checkpoint_id");
    expect(query.mock.calls[0]?.[0]).toContain("snapshot.status = 'committed'");
  });

  it("rejects a missing checkpoint and a viewer", async () => {
    const missing = createClient([{
      rows: [{
        ...record("committed"),
        id: null,
        repository: "https://github.com/acme/engineering-director",
        currentWorkspaceRevision: "8",
        activeOperationId: null,
        leaseValid: null,
        workspaceStatus: "active",
        memberRole: "owner",
      }],
    }]);
    await expect(getLatestCommittedWorkspaceSnapshot(missing.client, {
      tenantId, workspaceId, userSubject,
    })).rejects.toThrow("no committed checkpoint");

    const viewer = createClient([{
      rows: [{
        ...record("committed"),
        repository: "https://github.com/acme/engineering-director",
        currentWorkspaceRevision: "8",
        activeOperationId: null,
        leaseValid: null,
        workspaceStatus: "active",
        memberRole: "viewer",
      }],
    }]);
    await expect(getLatestCommittedWorkspaceSnapshot(viewer.client, {
      tenantId, workspaceId, userSubject,
    })).rejects.toThrow("write access");
  });

  it("requires the expected live operation lease when restoring under a claim", async () => {
    const { client } = createClient([{
      rows: [{
        ...record("committed"),
        repository: "https://github.com/acme/engineering-director",
        currentWorkspaceRevision: "8",
        activeOperationId: "50000000-0000-4000-8000-000000000005",
        leaseValid: true,
        workspaceStatus: "active",
        memberRole: "owner",
      }],
    }]);
    await expect(getLatestCommittedWorkspaceSnapshot(client, {
      tenantId, workspaceId, userSubject,
      expectedOperationId: operationId,
    })).rejects.toThrow("no longer owns the workspace lease");
  });
});
