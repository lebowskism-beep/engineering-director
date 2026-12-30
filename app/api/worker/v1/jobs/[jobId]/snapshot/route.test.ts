import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateSignedLocalWorkerRequest: vi.fn(),
  WorkerRequestRejectedError: class WorkerRequestRejectedError extends Error {},
  withDatabaseTransactionContext: vi.fn(),
  getLeasedLocalWorkerSnapshot: vi.fn(),
  loadCommittedWorkspaceSnapshotForWorker: vi.fn(),
}));

vi.mock("../../../../../../../src/sandbox/local-worker-http-auth.js", () => ({
  authenticateSignedLocalWorkerRequest: mocks.authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError: mocks.WorkerRequestRejectedError,
}));
vi.mock("../../../../../../../src/db/transaction.js", () => ({
  withDatabaseTransactionContext: mocks.withDatabaseTransactionContext,
}));
vi.mock("../../../../../../../src/db/local-worker-jobs.js", () => ({
  getLeasedLocalWorkerSnapshot: mocks.getLeasedLocalWorkerSnapshot,
}));
vi.mock("../../../../../../../src/storage/workspace-snapshot-service.js", () => ({
  loadCommittedWorkspaceSnapshotForWorker: mocks.loadCommittedWorkspaceSnapshotForWorker,
}));

import { POST } from "./route";

const worker = {
  workerId: "33000000-0000-4000-8000-000000000003",
  tenantId: "11000000-0000-4000-8000-000000000001",
  workspaceId: "22000000-0000-4000-8000-000000000002",
  pairedBySubject: "paired-owner",
};
const jobId = "66000000-0000-4000-8000-000000000006";
const attemptId = "77000000-0000-4000-8000-000000000007";
const body = JSON.stringify({ attemptId, fencingToken: "9" });
const archive = Buffer.from("verified-gzip-snapshot");

function request(text = body, contentType = "application/json") {
  return new Request(`https://apprentice.example/api/worker/v1/jobs/${jobId}/snapshot`, {
    method: "POST",
    headers: { "content-type": contentType },
    body: text,
  });
}

describe("signed worker snapshot transfer endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateSignedLocalWorkerRequest.mockResolvedValue(worker);
    mocks.withDatabaseTransactionContext.mockResolvedValue({
      snapshotId: "aa000000-0000-4000-8000-00000000000a",
      snapshotSha256: "c".repeat(64),
      snapshotBytes: archive.byteLength,
      snapshotFiles: 2,
    });
    mocks.loadCommittedWorkspaceSnapshotForWorker.mockResolvedValue({
      snapshot: {
        id: "aa000000-0000-4000-8000-00000000000a",
        archiveSha256: "c".repeat(64),
        byteCount: archive.byteLength,
        fileCount: 2,
        workspaceRevision: 7,
      },
      archive,
    });
  });

  it("transfers only the exact committed snapshot bound to the current lease", async () => {
    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-type")).toBe("application/gzip");
    expect(response.headers.get("x-apprentice-snapshot-sha256")).toBe("c".repeat(64));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(archive);
    expect(mocks.authenticateSignedLocalWorkerRequest).toHaveBeenCalledWith(
      expect.any(Request),
      Buffer.from(body, "utf8"),
    );
    expect(mocks.loadCommittedWorkspaceSnapshotForWorker).toHaveBeenCalledWith({
      tenantId: worker.tenantId,
      workspaceId: worker.workspaceId,
      snapshotId: "aa000000-0000-4000-8000-00000000000a",
      userSubject: worker.pairedBySubject,
      signal: expect.any(AbortSignal),
    });
  });

  it("rejects invalid request identity before authentication", async () => {
    const response = await POST(
      request(JSON.stringify({ attemptId, fencingToken: 0 })),
      { params: Promise.resolve({ jobId }) },
    );
    expect(response.status).toBe(400);
    expect(mocks.authenticateSignedLocalWorkerRequest).not.toHaveBeenCalled();
  });

  it("rejects a stale lease without accessing object storage", async () => {
    mocks.withDatabaseTransactionContext.mockResolvedValue(null);
    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(409);
    expect(mocks.loadCommittedWorkspaceSnapshotForWorker).not.toHaveBeenCalled();
  });

  it("rejects a lease that expires while the immutable archive is being retrieved", async () => {
    const grant = {
      snapshotId: "aa000000-0000-4000-8000-00000000000a",
      snapshotSha256: "c".repeat(64),
      snapshotBytes: archive.byteLength,
      snapshotFiles: 2,
    };
    mocks.withDatabaseTransactionContext
      .mockResolvedValueOnce(grant)
      .mockResolvedValueOnce(null);

    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(409);
    expect(mocks.withDatabaseTransactionContext).toHaveBeenCalledTimes(2);
  });

  it("rejects mismatched archive metadata", async () => {
    mocks.loadCommittedWorkspaceSnapshotForWorker.mockResolvedValueOnce({
      snapshot: {
        id: "aa000000-0000-4000-8000-00000000000a",
        archiveSha256: "d".repeat(64),
        byteCount: archive.byteLength,
        fileCount: 2,
        workspaceRevision: 7,
      },
      archive,
    });
    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(409);
  });

  it("rejects non-JSON requests and hides authentication/storage failures", async () => {
    const nonJson = await POST(request("{}", "text/plain"), { params: Promise.resolve({ jobId }) });
    mocks.authenticateSignedLocalWorkerRequest.mockRejectedValueOnce(
      new mocks.WorkerRequestRejectedError(),
    );
    const unauthorized = await POST(request(), { params: Promise.resolve({ jobId }) });
    mocks.loadCommittedWorkspaceSnapshotForWorker.mockRejectedValueOnce(new Error("storage detail"));
    const unavailable = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(nonJson.status).toBe(415);
    expect(unauthorized.status).toBe(401);
    expect(unavailable.status).toBe(503);
  });
});
