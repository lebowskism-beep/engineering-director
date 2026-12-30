import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateSignedLocalWorkerRequest: vi.fn(),
  WorkerRequestRejectedError: class WorkerRequestRejectedError extends Error {},
  withDatabaseTransactionContext: vi.fn(),
  renewLocalWorkerJobLease: vi.fn(),
}));

vi.mock("../../../../../../../src/sandbox/local-worker-http-auth.js", () => ({
  authenticateSignedLocalWorkerRequest: mocks.authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError: mocks.WorkerRequestRejectedError,
}));
vi.mock("../../../../../../../src/db/transaction.js", () => ({
  withDatabaseTransactionContext: mocks.withDatabaseTransactionContext,
}));
vi.mock("../../../../../../../src/db/local-worker-jobs.js", () => ({
  renewLocalWorkerJobLease: mocks.renewLocalWorkerJobLease,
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

function request(body = JSON.stringify({ attemptId, fencingToken: "3" }), contentType = "application/json") {
  return new Request(`https://apprentice.example/api/worker/v1/jobs/${jobId}/lease`, {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

describe("signed worker lease renewal endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateSignedLocalWorkerRequest.mockResolvedValue(worker);
    mocks.withDatabaseTransactionContext.mockResolvedValue({
      kind: "renewed",
      leaseExpiresAt: 1_800_000_015_000,
    });
  });

  it("authenticates and renews within the paired tenant context", async () => {
    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      renewed: true,
      runtimeLimitReached: false,
      leaseExpiresAt: 1_800_000_015_000,
    });
    expect(mocks.authenticateSignedLocalWorkerRequest.mock.calls[0]?.[1]).toEqual(
      Buffer.from(JSON.stringify({ attemptId, fencingToken: "3" }), "utf8"),
    );
    expect(mocks.withDatabaseTransactionContext).toHaveBeenCalledWith(
      {
        kind: "tenant",
        userSubject: worker.pairedBySubject,
        tenantId: worker.tenantId,
        workspaceId: worker.workspaceId,
      },
      expect.any(Function),
    );
  });

  it("reports the hard runtime ceiling without claiming a renewal", async () => {
    mocks.withDatabaseTransactionContext.mockResolvedValue({
      kind: "runtime-limit",
      leaseExpiresAt: 1_800_000_060_000,
    });
    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    await expect(response.json()).resolves.toMatchObject({
      renewed: false,
      runtimeLimitReached: true,
    });
  });

  it("rejects stale leases", async () => {
    mocks.withDatabaseTransactionContext.mockResolvedValue({ kind: "stale" });
    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(409);
  });

  it("rejects malformed job IDs and payloads before authentication", async () => {
    const badId = await POST(request(), { params: Promise.resolve({ jobId: "bad" }) });
    const badBody = await POST(
      request(JSON.stringify({ attemptId, fencingToken: 0 })),
      { params: Promise.resolve({ jobId }) },
    );
    expect(badId.status).toBe(400);
    expect(badBody.status).toBe(400);
    expect(mocks.authenticateSignedLocalWorkerRequest).not.toHaveBeenCalled();
  });

  it("rejects non-JSON and authentication failures", async () => {
    const nonJson = await POST(request("{}", "text/plain"), { params: Promise.resolve({ jobId }) });
    mocks.authenticateSignedLocalWorkerRequest.mockRejectedValueOnce(
      new mocks.WorkerRequestRejectedError(),
    );
    const unauthorized = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(nonJson.status).toBe(415);
    expect(unauthorized.status).toBe(401);
  });

  it("does not leak database errors", async () => {
    mocks.withDatabaseTransactionContext.mockRejectedValueOnce(new Error("database details"));
    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "The worker lease could not be renewed." });
  });
});
