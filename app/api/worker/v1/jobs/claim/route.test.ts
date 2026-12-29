import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateSignedLocalWorkerRequest: vi.fn(),
  WorkerRequestRejectedError: class WorkerRequestRejectedError extends Error {},
  withDatabaseTransactionContext: vi.fn(),
  claimLocalWorkerJob: vi.fn(),
}));

vi.mock("../../../../../../src/sandbox/local-worker-http-auth.js", () => ({
  authenticateSignedLocalWorkerRequest: mocks.authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError: mocks.WorkerRequestRejectedError,
}));
vi.mock("../../../../../../src/db/transaction.js", () => ({
  withDatabaseTransactionContext: mocks.withDatabaseTransactionContext,
}));
vi.mock("../../../../../../src/db/local-worker-jobs.js", () => ({
  claimLocalWorkerJob: mocks.claimLocalWorkerJob,
}));

import { POST } from "./route";

const worker = {
  workerId: "33000000-0000-4000-8000-000000000003",
  tenantId: "11000000-0000-4000-8000-000000000001",
  workspaceId: "22000000-0000-4000-8000-000000000002",
  pairedBySubject: "paired-owner",
};
const endpoint = "https://apprentice.example/api/worker/v1/jobs/claim";

function request(body = "{}", contentType = "application/json") {
  return new Request(endpoint, {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

describe("signed worker job claim endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateSignedLocalWorkerRequest.mockResolvedValue(worker);
    mocks.withDatabaseTransactionContext.mockResolvedValue({ kind: "no-job" });
  });

  it("authenticates a signed empty request and claims within the paired tenant context", async () => {
    const job = {
      jobId: "66000000-0000-4000-8000-000000000006",
      attemptId: "77000000-0000-4000-8000-000000000007",
      fencingToken: 1,
    };
    mocks.withDatabaseTransactionContext.mockResolvedValue({ kind: "claimed", job });

    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ job });
    expect(mocks.authenticateSignedLocalWorkerRequest).toHaveBeenCalledOnce();
    expect(mocks.authenticateSignedLocalWorkerRequest.mock.calls[0]?.[1]).toEqual(Buffer.from("{}", "utf8"));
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

  it("returns an empty job result when no queued work is available", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ job: null });
  });

  it("rejects non-empty payloads before worker authentication", async () => {
    const response = await POST(request(JSON.stringify({ command: "run" })));
    expect(response.status).toBe(400);
    expect(mocks.authenticateSignedLocalWorkerRequest).not.toHaveBeenCalled();
  });

  it("rejects non-JSON requests before worker authentication", async () => {
    const response = await POST(request("{}", "text/plain"));
    expect(response.status).toBe(415);
    expect(mocks.authenticateSignedLocalWorkerRequest).not.toHaveBeenCalled();
  });

  it("maps invalid signatures and replays to a generic unauthorized response", async () => {
    mocks.authenticateSignedLocalWorkerRequest.mockRejectedValueOnce(
      new mocks.WorkerRequestRejectedError(),
    );
    const response = await POST(request());
    expect(response.status).toBe(401);
  });

  it("fails closed when the worker was paused before claim", async () => {
    mocks.withDatabaseTransactionContext.mockResolvedValue({ kind: "worker-inactive" });
    const response = await POST(request());
    expect(response.status).toBe(409);
  });

  it("does not leak database errors", async () => {
    mocks.withDatabaseTransactionContext.mockRejectedValueOnce(new Error("database details"));
    const response = await POST(request());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "The worker job could not be claimed." });
  });
});
