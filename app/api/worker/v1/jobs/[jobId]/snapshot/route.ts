import { getLeasedLocalWorkerSnapshot } from "../../../../../../../src/db/local-worker-jobs.js";
import { withDatabaseTransactionContext } from "../../../../../../../src/db/transaction.js";
import { loadCommittedWorkspaceSnapshotForWorker } from "../../../../../../../src/storage/workspace-snapshot-service.js";
import {
  authenticateSignedLocalWorkerRequest,
  WorkerRequestRejectedError,
} from "../../../../../../../src/sandbox/local-worker-http-auth.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../../../src/security/read-bounded-request-text.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function privateJson(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/** Transfers only the immutable snapshot bound to the worker's live lease. */
export async function POST(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
): Promise<Response> {
  const { jobId } = await context.params;
  if (!UUID_PATTERN.test(jobId)) {
    return privateJson({ error: "The worker job identity is invalid." }, 400);
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateJson({ error: "A JSON request is required." }, 415);
  }

  let bodyText: string;
  try {
    bodyText = await readBoundedRequestText(request, 1024);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      error instanceof RequestBodyTooLargeError ? 413 : 400,
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return privateJson({ error: "The request body is invalid." }, 400);
  }
  if (
    typeof body !== "object" || body === null || Array.isArray(body) ||
    Object.keys(body).sort().join(",") !== "attemptId,fencingToken" ||
    typeof (body as Record<string, unknown>).attemptId !== "string" ||
    !UUID_PATTERN.test((body as Record<string, unknown>).attemptId as string) ||
    typeof (body as Record<string, unknown>).fencingToken !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test((body as Record<string, unknown>).fencingToken as string)
  ) {
    return privateJson({ error: "The snapshot request identity is invalid." }, 400);
  }

  try {
    const worker = await authenticateSignedLocalWorkerRequest(request, Buffer.from(bodyText, "utf8"));
    const identity = {
      workerId: worker.workerId,
      tenantId: worker.tenantId,
      workspaceId: worker.workspaceId,
      jobId,
      attemptId: (body as { attemptId: string }).attemptId,
      fencingToken: (body as { fencingToken: string }).fencingToken,
    };
    const snapshotRef = await withDatabaseTransactionContext(
      {
        kind: "tenant",
        userSubject: worker.pairedBySubject,
        tenantId: worker.tenantId,
        workspaceId: worker.workspaceId,
      },
      (client) => getLeasedLocalWorkerSnapshot(client, identity),
    );
    if (!snapshotRef) {
      return privateJson({ error: "The worker lease is stale or no longer active." }, 409);
    }

    const loaded = await loadCommittedWorkspaceSnapshotForWorker({
      tenantId: worker.tenantId,
      workspaceId: worker.workspaceId,
      snapshotId: snapshotRef.snapshotId,
      userSubject: worker.pairedBySubject,
      signal: request.signal,
    });
    if (
      loaded.snapshot.archiveSha256 !== snapshotRef.snapshotSha256 ||
      loaded.snapshot.byteCount !== snapshotRef.snapshotBytes ||
      loaded.snapshot.fileCount !== snapshotRef.snapshotFiles ||
      loaded.archive.byteLength !== snapshotRef.snapshotBytes
    ) {
      return privateJson({ error: "The committed snapshot does not match the leased job." }, 409);
    }

    // Storage reads can outlive the short worker lease. Revalidate the exact
    // attempt after retrieval so an expired/reassigned lease cannot receive
    // bytes merely because it was valid when the transfer began.
    const stillLeased = await withDatabaseTransactionContext(
      {
        kind: "tenant",
        userSubject: worker.pairedBySubject,
        tenantId: worker.tenantId,
        workspaceId: worker.workspaceId,
      },
      (client) => getLeasedLocalWorkerSnapshot(client, identity),
    );
    if (
      !stillLeased ||
      stillLeased.snapshotId !== snapshotRef.snapshotId ||
      stillLeased.snapshotSha256 !== snapshotRef.snapshotSha256
    ) {
      return privateJson({ error: "The worker lease expired during snapshot retrieval." }, 409);
    }

    return new Response(new Uint8Array(loaded.archive), {
      status: 200,
      headers: {
        "Content-Type": "application/gzip",
        "Content-Length": String(loaded.archive.byteLength),
        "Content-Disposition": 'attachment; filename="apprentice-workspace-snapshot.snapshot.gz"',
        "Cache-Control": "private, no-store",
        "X-Apprentice-Snapshot-Id": loaded.snapshot.id,
        "X-Apprentice-Snapshot-SHA256": loaded.snapshot.archiveSha256,
        "X-Apprentice-Snapshot-Revision": String(loaded.snapshot.workspaceRevision),
        "X-Apprentice-Snapshot-Manifest-SHA256": loaded.snapshot.manifestSha256,
        "X-Apprentice-Snapshot-Repository": loaded.repository,
      },
    });
  } catch (error) {
    if (error instanceof WorkerRequestRejectedError) {
      return privateJson({ error: "Worker authentication failed or the request was already used." }, 401);
    }
    return privateJson({ error: "The exact committed worker snapshot could not be transferred." }, 503);
  }
}
