import { createPublicKey } from "node:crypto";
import {
  verifyWorkerRequest,
  WORKER_REQUEST_MAX_CLOCK_SKEW_MS,
  type SignedWorkerRequest,
} from "./local-worker-auth.js";
import {
  consumeLocalWorkerRequestNonce,
  findLocalWorkerForAuthentication,
} from "../db/local-workers.js";
import {
  withDatabaseTransaction,
  withDatabaseTransactionContext,
} from "../db/transaction.js";

const HEADER = {
  workerId: "x-apprentice-worker-id",
  keyId: "x-apprentice-worker-key-id",
  requestId: "x-apprentice-worker-request-id",
  timestamp: "x-apprentice-worker-timestamp",
  nonce: "x-apprentice-worker-nonce",
  bodySha256: "x-apprentice-worker-body-sha256",
  signature: "x-apprentice-worker-signature",
} as const;

export class WorkerRequestRejectedError extends Error {\n  constructor() {\n    super("Worker request was not accepted.");\n    this.name = "WorkerRequestRejectedError";\n  }\n}\n\nexport interface AuthenticatedLocalWorker {
  workerId: string;
  tenantId: string;
  workspaceId: string;
  pairedBySubject: string;
}

/**
 * Verifies a signed worker request, then consumes its nonce in a separate
 * transaction scoped to the paired owner's signed tenant/workspace identity.
 * No request handler may perform work before this function succeeds.
 */
export async function authenticateSignedLocalWorkerRequest(
  request: Request,
  body: Uint8Array,
  now = Date.now(),
): Promise<AuthenticatedLocalWorker> {
  const url = new URL(request.url);
  if (request.method !== "POST" || url.search || url.hash) {
    throw new WorkerRequestRejectedError();
  }

  const values = Object.fromEntries(
    Object.entries(HEADER).map(([key, header]) => [key, request.headers.get(header) ?? ""]),
  );
  const timestampText = values.timestamp;
  if (!/^\\d{10,16}$/.test(timestampText)) {
    throw new WorkerRequestRejectedError();
  }
  const timestamp = Number(timestampText);
  if (!Number.isSafeInteger(timestamp)) {
    throw new WorkerRequestRejectedError();
  }

  const identity = await withDatabaseTransaction((client) =>
    findLocalWorkerForAuthentication(client, values.workerId, values.keyId),
  );
  if (!identity || identity.status !== "active") {
    throw new WorkerRequestRejectedError();
  }

  const signed: SignedWorkerRequest = {
    workerId: values.workerId,
    keyId: values.keyId,
    requestId: values.requestId,
    timestamp,
    nonce: values.nonce,
    method: "POST",
    path: url.pathname,
    bodySha256: values.bodySha256,
    signature: values.signature,
  };

  let verified = false;
  try {
    verified = verifyWorkerRequest(signed, {
      publicKey: createPublicKey(identity.publicKeyPem),
      now,
    });
  } catch {
    verified = false;
  }
  if (!verified) {
    throw new WorkerRequestRejectedError();
  }

  const accepted = await withDatabaseTransactionContext(
    {
      kind: "tenant",
      userSubject: identity.pairedBySubject,
      tenantId: identity.tenantId,
      workspaceId: identity.workspaceId,
    },
    (client) => consumeLocalWorkerRequestNonce(client, {
      workerId: identity.workerId,
      keyId: values.keyId,
      tenantId: identity.tenantId,
      workspaceId: identity.workspaceId,
      nonce: values.nonce,
      requestId: values.requestId,
      expiresAt: new Date(now + Math.max(4 * WORKER_REQUEST_MAX_CLOCK_SKEW_MS, 60_000)).toISOString(),
    }, now),
  );

  if (!accepted) {
    throw new WorkerRequestRejectedError();
  }

  return {
    workerId: identity.workerId,
    tenantId: identity.tenantId,
    workspaceId: identity.workspaceId,
    pairedBySubject: identity.pairedBySubject,
  };
}
