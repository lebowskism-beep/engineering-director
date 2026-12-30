import { claimLocalWorkerJob } from "../../../../../../src/db/local-worker-jobs.js";
import { withDatabaseTransactionContext } from "../../../../../../src/db/transaction.js";
import {
  authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError,
} from "../../../../../../src/sandbox/local-worker-http-auth.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../../src/security/read-bounded-request-text.js";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

/** Claims at most one fixed-capability job for an authenticated paired worker. */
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
    return privateJson({ error: "The claim payload must be an empty JSON object." }, { status: 400 });
  }

  try {
    const worker = await authenticateSignedLocalWorkerRequest(request, Buffer.from(bodyText, "utf8"));
    const result = await withDatabaseTransactionContext(
      {
        kind: "tenant",
        userSubject: worker.pairedBySubject,
        tenantId: worker.tenantId,
        workspaceId: worker.workspaceId,
      },
      (client) => claimLocalWorkerJob(client, {
        workerId: worker.workerId,
        tenantId: worker.tenantId,
        workspaceId: worker.workspaceId,
      }),
    );

    if (result.kind === "worker-inactive") {
      return privateJson({ error: "The paired worker is no longer active." }, { status: 409 });
    }
    return privateJson({ job: result.kind === "claimed" ? result.job : null });
  } catch (error) {
    if (error instanceof WorkerRequestRejectedError) {
      return privateJson({ error: "Worker authentication failed or the request was already used." }, { status: 401 });
    }
    return privateJson({ error: "The worker job could not be claimed." }, { status: 503 });
  }
}
