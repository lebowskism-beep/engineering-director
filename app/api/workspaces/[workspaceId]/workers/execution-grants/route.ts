import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { grantLocalWorkerTaskExecution } from "../../../../../../src/db/local-worker-execution-grants.js";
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

/** Explicit owner/admin approval for one exact task and the node_builtin_tests capability. */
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
    if (found.oauthClientId !== undefined) return reply({ error: "External OAuth clients cannot create or revoke local execution grants." }, 403);
    identity = found;
  } catch { return reply({ error: "Sign-in verification is temporarily unavailable." }, 503); }

  const { workspaceId } = await context.params;
  if (!UUID.test(workspaceId)) return reply({ error: "A valid workspace identifier is required." }, 400);
  let body: unknown;
  try { body = JSON.parse(await readBoundedRequestText(request, 2048)); }
  catch (error) {
    return reply(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      error instanceof RequestBodyTooLargeError ? 413 : 400,
    );
  }
  if (typeof body !== "object" || body === null || Array.isArray(body) ||
      Object.keys(body).length !== 2 || typeof (body as Record<string, unknown>).taskId !== "string" ||
      !UUID.test((body as Record<string, unknown>).taskId as string) ||
      typeof (body as Record<string, unknown>).snapshotId !== "string" ||
      !UUID.test((body as Record<string, unknown>).snapshotId as string)) {
    return reply({ error: "Only one task ID and one exact committed snapshot ID can be approved." }, 400);
  }

  try {
    const result = await withAuthenticatedTenantTransaction(
      { userSubject: identity.userSubject, tenantId: request.headers.get(TENANT_HEADER) },
      async (client, membership) => {
        if (membership.role !== "owner" && membership.role !== "admin") return { kind: "forbidden" as const };
        await setDatabaseTransactionIdentityContext(client, {
          kind: "tenant", userSubject: identity.userSubject,
          tenantId: membership.tenantId, workspaceId,
        });
        return {
          kind: "granted" as const,
          grant: await grantLocalWorkerTaskExecution(client, {
            tenantId: membership.tenantId, workspaceId,
            taskId: (body as { taskId: string }).taskId,
            snapshotId: (body as { snapshotId: string }).snapshotId,
            actorSubject: identity.userSubject,
          }),
        };
      },
    );
    if (result.kind === "forbidden") return reply({ error: "Only workspace owners and admins can approve local execution." }, 403);
    return reply({ ...result.grant, capability: "node_builtin_tests" }, 201);
  } catch (error) {
    if (error instanceof TenantSelectionError) {
      return reply({ error: error.message, code: error.code }, error.code === "tenant_selection_required" ? 409 : 403);
    }
    const message = error instanceof Error ? error.message : "";
    if (message.includes("unavailable for explicit local execution approval") || message.includes("exact committed snapshot is unavailable")) {
      return reply({ error: "The task is not eligible for local execution approval." }, 409);
    }
    return reply({ error: "The task execution grant could not be created." }, 503);
  }
}
