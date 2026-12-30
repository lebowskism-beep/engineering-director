import { authenticateNeonUser } from "../../../../../../../src/auth/neon-managed-auth";
import { revokeLocalWorkerTaskExecution } from "../../../../../../../src/db/local-worker-execution-grants.js";
import { withAuthenticatedTenantTransaction } from "../../../../../../../src/db/tenant-transaction";
import { setDatabaseTransactionIdentityContext } from "../../../../../../../src/db/transaction";
import { TenantSelectionError } from "../../../../../../../src/web/tenant-context";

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

/** Only the approving user can revoke an unused, unexpired grant. */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; grantId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) return reply({ error: "This request was not accepted." }, 403);
  let identity: { userSubject: string };
  try {
    const found = await authenticateNeonUser(request);
    if (!found) return reply({ error: "Sign in to continue." }, 401);
    if (found.oauthClientId !== undefined) return reply({ error: "External OAuth clients cannot create or revoke local execution grants." }, 403);
    identity = found;
  } catch { return reply({ error: "Sign-in verification is temporarily unavailable." }, 503); }

  const { workspaceId, grantId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(grantId)) {
    return reply({ error: "Valid workspace and grant identifiers are required." }, 400);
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
          kind: "revoked" as const,
          revoked: await revokeLocalWorkerTaskExecution(client, {
            tenantId: membership.tenantId, workspaceId, grantId,
            actorSubject: identity.userSubject,
          }),
        };
      },
    );
    if (result.kind === "forbidden") return reply({ error: "Only workspace owners and admins can revoke local execution approval." }, 403);
    if (!result.revoked) return reply({ error: "The grant is unavailable, already consumed, expired, or was approved by another user." }, 409);
    return reply({ revoked: true }, 200);
  } catch (error) {
    if (error instanceof TenantSelectionError) {
      return reply({ error: error.message, code: error.code }, error.code === "tenant_selection_required" ? 409 : 403);
    }
    return reply({ error: "The task execution grant could not be revoked." }, 503);
  }
}
