import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "test-storage-smoke-token-0123456789abcdef";

const mocks = vi.hoisted(() => {
  let stored: { objectKey: string; body: Buffer } | null = null;
  const storage = {
    putArchive: vi.fn(async (input: { objectKey: string; body: Buffer; sha256: string }) => {
      stored = { objectKey: input.objectKey, body: input.body };
    }),
    getArchive: vi.fn(async (objectKey: string) => stored?.objectKey === objectKey
      ? { body: stored.body, contentLength: stored.body.byteLength, etag: '"etag"' }
      : null),
    headArchive: vi.fn(async (objectKey: string) => stored?.objectKey === objectKey
      ? { contentLength: stored.body.byteLength, etag: '"etag"' }
      : null),
    deleteArchive: vi.fn(async (objectKey: string) => {
      if (stored?.objectKey === objectKey) stored = null;
    }),
  };
  const getConfig = vi.fn(() => ({ branchId: "br-square-cherry-bnebyc7x" }));
  const createStorage = vi.fn(() => storage);
  const reset = () => {
    stored = null;
    storage.putArchive.mockImplementation(async (input) => {
      stored = { objectKey: input.objectKey, body: input.body };
    });
    storage.getArchive.mockImplementation(async (objectKey) => stored?.objectKey === objectKey
      ? { body: stored.body, contentLength: stored.body.byteLength, etag: '"etag"' }
      : null);
    storage.headArchive.mockImplementation(async (objectKey) => stored?.objectKey === objectKey
      ? { contentLength: stored.body.byteLength, etag: '"etag"' }
      : null);
    storage.deleteArchive.mockImplementation(async (objectKey) => {
      if (stored?.objectKey === objectKey) stored = null;
    });
  };
  return { storage, getConfig, createStorage, reset };
});

vi.mock("../../../../src/storage/neon-object-storage.js", () => ({
  getNeonObjectStorageConfig: mocks.getConfig,
  createNeonObjectStorage: mocks.createStorage,
}));

import { POST } from "./route.js";

function authorizedRequest(): Request {
  return new Request("https://example.test/api/internal/storage-smoke", {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}` },
  });
}

describe("preview object storage smoke endpoint", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", "feat/product-app");
    vi.stubEnv("ED_PREVIEW_STORAGE_SMOKE_TOKEN", TOKEN);
    mocks.reset();
    vi.clearAllMocks();
    mocks.getConfig.mockReturnValue({ branchId: "br-square-cherry-bnebyc7x" } as never);
  });

  it("uploads, reads, verifies, and deletes a small private object with operator authorization", async () => {
    const response = await POST(authorizedRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      uploadAndReadVerified: true,
      cleanupSucceeded: true,
      byteCount: expect.any(Number),
    });
    expect(mocks.storage.putArchive).toHaveBeenCalledOnce();
    expect(mocks.storage.getArchive).toHaveBeenCalledOnce();
    expect(mocks.storage.headArchive).toHaveBeenCalledOnce();
    expect(mocks.storage.deleteArchive).toHaveBeenCalledOnce();
  });

  it("does not perform storage operations without a bearer token", async () => {
    const response = await POST(new Request("https://example.test/api/internal/storage-smoke", { method: "POST" }));
    expect(response.status).toBe(404);
    expect(mocks.getConfig).not.toHaveBeenCalled();
    expect(mocks.createStorage).not.toHaveBeenCalled();
  });

  it("rejects an incorrect operator token before reading storage configuration", async () => {
    const response = await POST(new Request("https://example.test/api/internal/storage-smoke", {
      method: "POST",
      headers: { authorization: "Bearer incorrect-token" },
    }));
    expect(response.status).toBe(404);
    expect(mocks.getConfig).not.toHaveBeenCalled();
    expect(mocks.createStorage).not.toHaveBeenCalled();
  });

  it("fails closed when the operator token is not configured", async () => {
    vi.stubEnv("ED_PREVIEW_STORAGE_SMOKE_TOKEN", "");
    const response = await POST(authorizedRequest());
    expect(response.status).toBe(404);
    expect(mocks.getConfig).not.toHaveBeenCalled();
  });

  it("is unavailable outside Vercel Preview", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const response = await POST(authorizedRequest());
    expect(response.status).toBe(404);
    expect(mocks.getConfig).not.toHaveBeenCalled();
  });

  it("is unavailable when the configured storage branch is not the isolated Preview branch", async () => {
    mocks.getConfig.mockReturnValue({ branchId: "br-production" } as never);
    const response = await POST(authorizedRequest());
    expect(response.status).toBe(404);
    expect(mocks.createStorage).not.toHaveBeenCalled();
  });

  it("reports a failed verification but still attempts object cleanup", async () => {
    mocks.storage.getArchive.mockResolvedValue(null);
    const response = await POST(authorizedRequest());
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      ok: false,
      uploadAndReadVerified: false,
      cleanupSucceeded: true,
    });
    expect(mocks.storage.deleteArchive).toHaveBeenCalledOnce();
  });

  it("reports cleanup failure without exposing provider details", async () => {
    mocks.storage.deleteArchive.mockRejectedValue(new Error("secret provider error"));
    const response = await POST(authorizedRequest());
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      ok: false,
      uploadAndReadVerified: true,
      cleanupSucceeded: false,
      failures: [{ stage: "cleanup", category: "STORAGE_REQUEST_FAILED" }],
    });
    expect(JSON.stringify(body)).not.toContain("secret provider error");
  });

  it("normalizes signature rejection without returning provider error details", async () => {
    const error = Object.assign(new Error("secret provider detail"), {
      status: 403,
      s3Code: "SignatureDoesNotMatch",
    });
    mocks.storage.putArchive.mockRejectedValue(error);

    const response = await POST(authorizedRequest());
    const body = await response.json();
    const serialized = JSON.stringify(body);

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      ok: false,
      uploadAndReadVerified: false,
      cleanupSucceeded: true,
      failures: [{ stage: "upload", category: "SIGNATURE_REJECTED" }],
    });
    expect(serialized).not.toContain("SignatureDoesNotMatch");
    expect(serialized).not.toContain("secret provider detail");
  });
});
