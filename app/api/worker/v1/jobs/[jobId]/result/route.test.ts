import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateSignedLocalWorkerRequest: vi.fn(),
  WorkerRequestRejectedError: class WorkerRequestRejectedError extends Error {},
  withDatabaseTransactionContext: vi.fn(),
  submitLocalWorkerJobResult: vi.fn(),
  safeParse: vi.fn(),
}));

vi.mock("../../../../../../../src/sandbox/local-worker-http-auth.js", () => ({
  authenticateSignedLocalWorkerRequest: mocks.authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError: mocks.WorkerRequestRejectedError,
}));
vi.mock("../../../../../../../src/db/transaction.js", () => ({
  withDatabaseTransactionContext: mocks.withDatabaseTransactionContext,
}));
vi.mock("../../../../../../../src/db/local-worker-jobs.js", () => ({
  submitLocalWorkerJobResult: mocks.submitLocalWorkerJobResult,
}));
vi.mock("../../../../../../../src/sandbox/local-worker-protocol.js", () => ({
  LocalWorkerResultSchema: { safeParse: mocks.safeParse },
}));

import { POST } from "./route";

const worker = {
  workerId: "33000000-0000-4000-8000-000000000003",
  tenantId: "11000000-0000-4000-8000-000000000001",
  workspaceId: "22000000-0000-4000-8000-000000000002",
  pairedBySubject: "paired-owner",
};
const jobId = "66000000-0000-4000-8000-000000000006";
const payload = {
  protocolVersion: 1,
  jobId,
  attemptId: "77000000-0000-4000-8000-000000000007",
  workerId: worker.workerId,
  fencingToken: "3",
  capability: "node_builtin_tests",
  status: "passed",
  exitCode: 0,
  snapshotSha256: "a".repeat(64),
  durationMs: 1500,
  runtimeId: "oci:sha256:runtime",
  stdout: "",
  stderr: "",
  artifacts: [],
};

function request(body = JSON.stringify(payload), contentType = "application/json") {
  return new Request(`https://apprentice.example/api/worker/v1/jobs/${jobId}/result`, {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

describe("signed worker result endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateSignedLocalWorkerRequest.mockResolvedValue(worker);
    mocks.safeParse.mockImplementation((value) => ({ success: true, data: value }));
    mocks.withDatabaseTransactionContext.mockResolvedValue({ kind: "accepted", resultId: "result-1" });
  });

  it("validates, authenticates and records a result in the paired tenant context", async () => {
    const body = JSON.stringify(payload);
    const response = await POST(request(body), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ accepted: true, resultId: "result-1" });
    expect(mocks.safeParse).toHaveBeenCalledWith(payload);
    expect(mocks.authenticateSignedLocalWorkerRequest).toHaveBeenCalledWith(
      expect.any(Request),
      Buffer.from(body, "utf8"),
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

  it("rejects malformed schemas and path/body job mismatches before authentication", async () => {
    mocks.safeParse.mockReturnValueOnce({ success: false });
    const invalid = await POST(request(), { params: Promise.resolve({ jobId }) });
    const mismatch = await POST(
      request(JSON.stringify({ ...payload, jobId: "88000000-0000-4000-8000-000000000008" })),
      { params: Promise.resolve({ jobId }) },
    );
    expect(invalid.status).toBe(400);
    expect(mismatch.status).toBe(400);
    expect(mocks.authenticateSignedLocalWorkerRequest).not.toHaveBeenCalled();
  });

  it("rejects a result whose worker identity does not match the signer", async () => {
    mocks.safeParse.mockReturnValueOnce({
      success: true,
      data: { ...payload, workerId: "44000000-0000-4000-8000-000000000004" },
    });
    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(401);
    expect(mocks.withDatabaseTransactionContext).not.toHaveBeenCalled();
  });

  it("returns conflict for a stale result", async () => {
    mocks.withDatabaseTransactionContext.mockResolvedValue({ kind: "stale" });
    const response = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(response.status).toBe(409);
  });

  it("rejects oversized and non-JSON result bodies", async () => {
    const nonJson = await POST(request("{}", "text/plain"), { params: Promise.resolve({ jobId }) });
    const tooLarge = await POST(request("x".repeat(64_001)), { params: Promise.resolve({ jobId }) });
    expect(nonJson.status).toBe(415);
    expect(tooLarge.status).toBe(413);
  });

  it("maps replayed signatures to unauthorized and hides database errors", async () => {
    mocks.authenticateSignedLocalWorkerRequest.mockRejectedValueOnce(
      new mocks.WorkerRequestRejectedError(),
    );
    const unauthorized = await POST(request(), { params: Promise.resolve({ jobId }) });
    mocks.withDatabaseTransactionContext.mockRejectedValueOnce(new Error("database details"));
    const unavailable = await POST(request(), { params: Promise.resolve({ jobId }) });
    expect(unauthorized.status).toBe(401);
    expect(unavailable.status).toBe(503);
    await expect(unavailable.json()).resolves.toEqual({ error: "The worker result could not be recorded." });
  });
});
