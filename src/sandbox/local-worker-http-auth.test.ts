import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signWorkerRequest, type WorkerRequestToSign } from "./local-worker-auth.js";

const mocks = vi.hoisted(() => ({
  findLocalWorkerForAuthentication: vi.fn(),
  consumeLocalWorkerRequestNonce: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  withDatabaseTransactionContext: vi.fn(),
}));

vi.mock("../db/local-workers.js", () => ({
  findLocalWorkerForAuthentication: mocks.findLocalWorkerForAuthentication,
  consumeLocalWorkerRequestNonce: mocks.consumeLocalWorkerRequestNonce,
}));
vi.mock("../db/transaction.js", () => ({
  withDatabaseTransaction: mocks.withDatabaseTransaction,
  withDatabaseTransactionContext: mocks.withDatabaseTransactionContext,
}));

import {
  authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError,
} from "./local-worker-http-auth.js";

const workerId = "30000000-0000-4000-8000-000000000003";
const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const pairedBySubject = "paired-owner-subject";
const keyId = "worker-key-01";
const requestId = "40000000-0000-4000-8000-000000000004";
const now = 1_800_000_000_000;
const body = Buffer.from("{}", "utf8");
const pair = generateKeyPairSync("ed25519");
const otherPair = generateKeyPairSync("ed25519");
const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();

function signedRequest(privateKey = pair.privateKey, overrides: Partial<WorkerRequestToSign> = {}) {
  const input: WorkerRequestToSign = {
    workerId,
    keyId,
    requestId,
    timestamp: now,
    nonce: "A".repeat(22),
    method: "POST",
    path: "/api/worker/v1/heartbeat",
    body,
    ...overrides,
  };
  const signed = signWorkerRequest(input, privateKey);
  const headers = new Headers({ "content-type": "application/json" });
  headers.set("x-apprentice-worker-id", signed.workerId);
  headers.set("x-apprentice-worker-key-id", signed.keyId);
  headers.set("x-apprentice-worker-request-id", signed.requestId);
  headers.set("x-apprentice-worker-timestamp", String(signed.timestamp));
  headers.set("x-apprentice-worker-nonce", signed.nonce);
  headers.set("x-apprentice-worker-body-sha256", signed.bodySha256);
  headers.set("x-apprentice-worker-signature", signed.signature);
  return new Request("https://apprentice.example/api/worker/v1/heartbeat", {
    method: "POST",
    headers,
    body,
  });
}

describe("signed local worker HTTP authentication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findLocalWorkerForAuthentication.mockResolvedValue({
      workerId, tenantId, workspaceId, pairedBySubject, publicKeyPem, status: "active",
    });
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => Promise<unknown>) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.withDatabaseTransactionContext.mockImplementation(async (
      context: unknown,
      work: (client: unknown) => Promise<unknown>,
    ) => {
      return work({ query: vi.fn(), release: vi.fn() });
    });
    mocks.consumeLocalWorkerRequestNonce.mockResolvedValue(true);
  });

  it("verifies the signature before consuming a nonce in the paired owner's tenant scope", async () => {
    const worker = await authenticateSignedLocalWorkerRequest(signedRequest(), body, now);
    expect(worker).toEqual({ workerId, tenantId, workspaceId, pairedBySubject, status: "active" });
    expect(mocks.findLocalWorkerForAuthentication).toHaveBeenCalledOnce();
    expect(mocks.withDatabaseTransactionContext).toHaveBeenCalledWith(
      { kind: "tenant", userSubject: pairedBySubject, tenantId, workspaceId },
      expect.any(Function),
    );
    expect(mocks.consumeLocalWorkerRequestNonce).toHaveBeenCalledOnce();
    expect(mocks.consumeLocalWorkerRequestNonce.mock.calls[0]?.[1]).toMatchObject({
      workerId, keyId, tenantId, workspaceId, requestId, nonce: "A".repeat(22),
    });
  });

  it("rejects a forged signature without consuming its nonce", async () => {
    await expect(authenticateSignedLocalWorkerRequest(
      signedRequest(otherPair.privateKey), body, now,
    )).rejects.toBeInstanceOf(WorkerRequestRejectedError);
    expect(mocks.consumeLocalWorkerRequestNonce).not.toHaveBeenCalled();
  });

  it("allows a paused worker to authenticate an already leased result", async () => {
    mocks.findLocalWorkerForAuthentication.mockResolvedValueOnce({
      workerId, tenantId, workspaceId, pairedBySubject, publicKeyPem, status: "paused",
    });
    await expect(authenticateSignedLocalWorkerRequest(signedRequest(), body, now))
      .resolves.toMatchObject({ workerId, tenantId, workspaceId, status: "paused" });
    expect(mocks.consumeLocalWorkerRequestNonce).toHaveBeenCalledOnce();
  });

  it("rejects revoked workers before signature processing", async () => {
    mocks.findLocalWorkerForAuthentication.mockResolvedValueOnce({
      workerId, tenantId, workspaceId, pairedBySubject, publicKeyPem, status: "revoked",
    });
    await expect(authenticateSignedLocalWorkerRequest(signedRequest(), body, now))
      .rejects.toBeInstanceOf(WorkerRequestRejectedError);
    expect(mocks.consumeLocalWorkerRequestNonce).not.toHaveBeenCalled();
  });

  it("rejects a replay when durable nonce consumption reports a conflict", async () => {
    mocks.consumeLocalWorkerRequestNonce.mockResolvedValueOnce(false);
    await expect(authenticateSignedLocalWorkerRequest(signedRequest(), body, now))
      .rejects.toBeInstanceOf(WorkerRequestRejectedError);
  });

  it("rejects malformed identity headers before database access", async () => {
    const valid = signedRequest();
    const headers = new Headers(valid.headers);
    headers.set("x-apprentice-worker-nonce", "short");
    const malformed = new Request(valid.url, { method: "POST", headers, body });
    await expect(authenticateSignedLocalWorkerRequest(malformed, body, now))
      .rejects.toBeInstanceOf(WorkerRequestRejectedError);
    expect(mocks.findLocalWorkerForAuthentication).not.toHaveBeenCalled();
  });

  it("rejects query strings rather than authenticating an ambiguous route", async () => {
    const request = signedRequest();
    const withQuery = new Request("https://apprentice.example/api/worker/v1/heartbeat?scope=other", { method: "POST", headers: request.headers, body });
    await expect(authenticateSignedLocalWorkerRequest(withQuery, body, now))
      .rejects.toBeInstanceOf(WorkerRequestRejectedError);
    expect(mocks.findLocalWorkerForAuthentication).not.toHaveBeenCalled();
  });
});
