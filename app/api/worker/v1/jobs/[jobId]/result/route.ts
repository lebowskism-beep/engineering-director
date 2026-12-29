import { submitLocalWorkerJobResult } from "../../../../../../../../src/db/local-worker-jobs.js";
import { withDatabaseTransactionContext } from "../../../../../../../../src/db/transaction.js";
import { LocalWorkerResultSchema } from "../../../../../../../../src/sandbox/local-worker-protocol.js";
import {
  authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError,
} from "../../../../../../../../src/sandbox/local-worker-http-auth.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../../../../src/security/read-bounded-request-text.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

/** Accepts one bounded, schema-validated result for the exact active attempt. */
export async function POST(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
): Promise<Response> {
  const { jobId } = await context.params;
  if (!UUID_PATTERN.test(jobId)) {
    return privateJson({ error: "The worker job identity is invalid." }, { status: 400 });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }

  let bodyText: string;
  try {
    bodyText = await readBoundedRequestText(request, 64_000);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The result is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return privateJson({ error: "The request body is invalid." }, { status: 400 });
  }
  const parsed = LocalWorkerResultSchema.safeParse(body);
  if (!parsed.success || parsed.data.jobId !== jobId) {
    return privateJson({ error: "The worker result is invalid for this job." }, { status: 400 });
  }

  try {
    const worker = await authenticateSignedLocalWorkerRequest(request, Buffer.from(bodyText, "utf8"));
    if (parsed.data.workerId !== worker.workerId) {
      return privateJson({ error: "The worker result identity does not match its signer." }, { status: 401 });
    }
    const result = await withDatabaseTransactionContext(
      {
        kind: "tenant",
        userSubject: worker.pairedBySubject,
        tenantId: worker.tenantId,
        workspaceId: worker.workspaceId,
      },
      (client) => submitLocalWorkerJobResult(client, {
        workerId: worker.workerId,
        tenantId: worker.tenantId,
        workspaceId: worker.workspaceId,
        result: parsed.data,
      }),
    );
    if (result.kind === "stale") {
      return privateJson({ error: "The worker result is stale or its lease has expired." }, { status: 409 });
    }
    return privateJson({ accepted: true, resultId: result.resultId });
  } catch (error) {
    if (error instanceof WorkerRequestRejectedError) {
      return privateJson({ error: "Worker authentication failed or the request was already used." }, { status: 401 });
    }
    return privateJson({ error: "The worker result could not be recorded." }, { status: 503 });
  }
}
