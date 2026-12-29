import { renewLocalWorkerJobLease } from "../../../../../../src/db/local-worker-jobs.js";
import { withDatabaseTransactionContext } from "../../../../../../src/db/transaction.js";
import {
  authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError,
} from "../../../../../../src/sandbox/local-worker-http-auth.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../../src/security/read-bounded-request-text.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

/** Renews one active worker lease without allowing its total runtime to grow. */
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
    Object.keys(body).sort().join(",") !== "attemptId,fencingToken" ||
    typeof (body as Record<string, unknown>).attemptId !== "string" ||
    !UUID_PATTERN.test((body as Record<string, unknown>).attemptId as string) ||
    typeof (body as Record<string, unknown>).fencingToken !== "number" ||
    !Number.isSafeInteger((body as Record<string, unknown>).fencingToken) ||
    ((body as Record<string, unknown>).fencingToken as number) < 1
  ) {
    return privateJson({ error: "The lease renewal payload is invalid." }, { status: 400 });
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
      (client) => renewLocalWorkerJobLease(client, {
        workerId: worker.workerId,
        tenantId: worker.tenantId,
        workspaceId: worker.workspaceId,
        jobId,
        attemptId: (body as { attemptId: string }).attemptId,
        fencingToken: (body as { fencingToken: number }).fencingToken,
      }),
    );

    if (result.kind === "stale") {
      return privateJson({ error: "The worker lease is no longer active." }, { status: 409 });
    }
    return privateJson({
      renewed: result.kind === "renewed",
      runtimeLimitReached: result.kind === "runtime-limit",
      leaseExpiresAt: result.leaseExpiresAt,
    });
  } catch (error) {
    if (error instanceof WorkerRequestRejectedError) {
      return privateJson({ error: "Worker authentication failed or the request was already used." }, { status: 401 });
    }
    return privateJson({ error: "The worker lease could not be renewed." }, { status: 503 });
  }
}
