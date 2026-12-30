import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { dispatchLocalWorkerOrchestrationTask } from "../../../../../../src/orchestration/local-worker-coordinator.js";
import { withAuthenticatedTenantTransaction } from "../../../../../../src/db/tenant-transaction";
import { setDatabaseTransactionIdentityContext } from "../../../../../../src/db/transaction";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../../../src/security/read-bounded-request-text.js";
import { TenantSelectionError } from "../../../../../../src/web/tenant-context";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function reply(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function sameOriginOrNativeBearer(request: Request): boolean {
  if (/^Bearer\s+[^\s]+$/i.test(request.headers.get("authorization")?.trim() ?? "")) return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) return reply({ error: "This request was not accepted." }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return reply({ error: "A JSON request is required." }, 415);
  }
  let identity: { userSubject: string };
  try {
    const found = await authenticateNeonUser(request);
    if (!found) return reply({ error: "Sign in to continue." }, 401);
    if (found.oauthClientId !== undefined) return reply({ error: "External OAuth clients cannot queue local worker jobs." }, 403);
    identity = found;
  } catch {
    return reply({ error: "Sign-in verification is temporarily unavailable." }, 503);
  }

  const { workspaceId } = await context.params;
  if (!UUID.test(workspaceId)) return reply({ error: "A valid workspace identifier is required." }, 400);

  let body: unknown;
  try {
    body = JSON.parse(await readBoundedRequestText(request, 4096));
  } catch (error) {
    return reply(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      error instanceof RequestBodyTooLargeError ? 413 : 400,
    );
  }
  if (
    typeof body !== "object" || body === null || Array.isArray(body) ||
    Object.keys(body).some((key) => key !== "taskId" && key !== "snapshotId" && key !== "executionGrantId")
  ) {
    return reply({ error: "Only a task ID, committed snapshot ID, and execution grant ID are accepted." }, 400);
  }
  const input = body as Record<string, unknown>;
  if (typeof input.taskId !== "string" || !UUID.test(input.taskId) ||
      typeof input.snapshotId !== "string" || !UUID.test(input.snapshotId) ||
      typeof input.executionGrantId !== "string" || !UUID.test(input.executionGrantId)) {
    return reply({ error: "Valid task, snapshot, and execution grant identifiers are required." }, 400);
  }

  try {
    const result = await withAuthenticatedTenantTransaction(
      { userSubject: identity.userSubject, tenantId: request.headers.get(TENANT_HEADER) },
      async (client, membership) => {
        if (membership.role !== "owner" && membership.role !== "admin") return { kind: "forbidden" as const };
        await setDatabaseTransactionIdentityContext(client, {
          kind: "tenant",
          userSubject: identity.userSubject,
          tenantId: membership.tenantId,
          workspaceId,
        });
        return dispatchLocalWorkerOrchestrationTask(client, {
          tenantId: membership.tenantId,
          workspaceId,
          taskId: input.taskId as string,
          snapshotId: input.snapshotId as string,
          executionGrantId: input.executionGrantId as string,
          actorSubject: identity.userSubject,
        });
      },
    );
    if (result.kind === "forbidden") return reply({ error: "Only workspace owners and admins can queue local worker jobs." }, 403);
    if (result.kind === "capacity-full" || result.kind === "not-runnable") {
      return reply({ error: "The orchestration task is not currently eligible for local-worker dispatch." }, 409);
    }
    return reply(
      { jobId: result.jobId, status: result.jobStatus, existing: result.existing },
      result.existing ? 200 : 201,
    );
  } catch (error) {
    if (error instanceof TenantSelectionError) {
      return reply({ error: error.message, code: error.code }, error.code === "tenant_selection_required" ? 409 : 403);
    }
    const message = error instanceof Error ? error.message : "";
    if (message.includes("unavailable or not runnable") || message.includes("exact committed snapshot") || message.includes("task-specific execution grant") || message.includes("execution grant was already consumed") || message.includes("different active worker job") || message.includes("until the orchestration task is explicitly retried")) {
      return reply({ error: "The task or snapshot is no longer eligible for execution." }, 409);
    }
    return reply({ error: "The local worker job could not be queued." }, 503);
  }
}
