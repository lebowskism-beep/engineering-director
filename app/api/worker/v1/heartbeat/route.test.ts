import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateSignedLocalWorkerRequest: vi.fn(),
  WorkerRequestRejectedError: class WorkerRequestRejectedError extends Error {},
  withDatabaseTransactionContext: vi.fn(),
  recoverExpiredLocalWorkerJobs: vi.fn(),
}));

vi.mock("../../../../../src/db/transaction.js", () => ({
  withDatabaseTransactionContext: mocks.withDatabaseTransactionContext,
}));
vi.mock("../../../../../src/db/local-worker-jobs.js", () => ({
  recoverExpiredLocalWorkerJobs: mocks.recoverExpiredLocalWorkerJobs,
}));
vi.mock("../../../../../src/sandbox/local-worker-http-auth.js", () => ({
  authenticateSignedLocalWorkerRequest: mocks.authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError: mocks.WorkerRequestRejectedError,
}));

import { POST } from "./route";

const endpoint = "https://apprentice.example/api/worker/v1/heartbeat";

function request(body = "{}", contentType = "application/json") {
  return new Request(endpoint, {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

describe("signed worker heartbeat endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateSignedLocalWorkerRequest.mockResolvedValue({
      workerId: "30000000-0000-4000-8000-000000000003",
      tenantId: "11000000-0000-4000-8000-000000000001",
      workspaceId: "22000000-0000-4000-8000-000000000002",
      pairedBySubject: "paired-owner",
      status: "active",
    });
    mocks.withDatabaseTransactionContext.mockImplementation(async (_scope, work) =>
      work({ query: vi.fn() }));
  });

  it("accepts an authenticated empty heartbeat and disables caching", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      accepted: true,
      workerId: "30000000-0000-4000-8000-000000000003",
    });
    expect(mocks.authenticateSignedLocalWorkerRequest).toHaveBeenCalledOnce();
    expect(mocks.recoverExpiredLocalWorkerJobs).toHaveBeenCalledWith(
      expect.anything(),
      {
        tenantId: "11000000-0000-4000-8000-000000000001",
        workspaceId: "22000000-0000-4000-8000-000000000002",
        limit: 25,
      },
    );
    expect(mocks.authenticateSignedLocalWorkerRequest.mock.calls[0]?.[1]).toEqual(Buffer.from("{}", "utf8"));
  });

  it("does not run recovery for a paused worker", async () => {
    mocks.authenticateSignedLocalWorkerRequest.mockResolvedValueOnce({
      workerId: "30000000-0000-4000-8000-000000000003",
      tenantId: "11000000-0000-4000-8000-000000000001",
      workspaceId: "22000000-0000-4000-8000-000000000002",
      pairedBySubject: "paired-owner",
      status: "paused",
    });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.withDatabaseTransactionContext).not.toHaveBeenCalled();
    expect(mocks.recoverExpiredLocalWorkerJobs).not.toHaveBeenCalled();
  });

  it("rejects non-empty heartbeat payloads before authentication", async () => {
    const response = await POST(request(JSON.stringify({ command: "run" })));
    expect(response.status).toBe(400);
    expect(mocks.authenticateSignedLocalWorkerRequest).not.toHaveBeenCalled();
  });

  it("rejects non-JSON requests before authentication", async () => {
    const response = await POST(request("{}", "text/plain"));
    expect(response.status).toBe(415);
    expect(mocks.authenticateSignedLocalWorkerRequest).not.toHaveBeenCalled();
  });

  it("maps invalid signatures and replay attempts to a generic 401", async () => {
    mocks.authenticateSignedLocalWorkerRequest.mockRejectedValueOnce(
      new mocks.WorkerRequestRejectedError(),
    );
    const response = await POST(request());
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: "Worker authentication failed or the request was already used.",
    });
  });

  it("does not misreport database outages as invalid worker credentials", async () => {
    mocks.authenticateSignedLocalWorkerRequest.mockRejectedValueOnce(new Error("database unavailable"));
    const response = await POST(request());
    expect(response.status).toBe(503);
  });
});
