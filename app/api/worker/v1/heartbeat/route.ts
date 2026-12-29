import { recoverExpiredLocalWorkerJobs } from "../../../../../src/db/local-worker-jobs.js";
import { withDatabaseTransactionContext } from "../../../../../src/db/transaction.js";
import {
  authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError,
} from "../../../../../src/sandbox/local-worker-http-auth.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../src/security/read-bounded-request-text.js";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

/** Accepts a signed worker heartbeat and reconciles a bounded batch of expired leases. */
export async function POST(request: Request): Promise<Response> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }

  let bodyText: string;
  try {
    bodyText = await readBoundedRequestText(request, 1024);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return privateJson({ error: "The request body is invalid." }, { status: 400 });
  }
  if (
    typeof body !== "object" || body === null || Array.isArray(body) ||
    Object.keys(body).length !== 0
  ) {
    return privateJson({ error: "The heartbeat payload must be an empty JSON object." }, { status: 400 });
  }

  try {
    const worker = await authenticateSignedLocalWorkerRequest(
      request,
      Buffer.from(bodyText, "utf8"),
    );
    const recovery = worker.status === "active"
      ? await withDatabaseTransactionContext(
          {
            kind: "tenant",
            userSubject: worker.pairedBySubject,
            tenantId: worker.tenantId,
            workspaceId: worker.workspaceId,
          },
          (client) => recoverExpiredLocalWorkerJobs(client, {
            tenantId: worker.tenantId,
            workspaceId: worker.workspaceId,
            limit: 25,
          }),
        )
      : { recovered: 0, requeued: 0, exhausted: 0 };
    return privateJson({
      accepted: true,
      workerId: worker.workerId,
      serverTime: Date.now(),
      recovery,
    });
  } catch (error) {
    if (error instanceof WorkerRequestRejectedError) {
      return privateJson({ error: "Worker authentication failed or the request was already used." }, { status: 401 });
    }
    return privateJson({ error: "Worker authentication is temporarily unavailable." }, { status: 503 });
  }
}
