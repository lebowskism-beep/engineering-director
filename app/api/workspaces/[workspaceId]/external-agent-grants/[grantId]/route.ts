import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { revokeExternalAgentGrant } from "../../../../../../src/db/external-agent-grants.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../../../src/db/workspace-transaction.js";
import { TenantSelectionError } from "../../../../../../src/web/tenant-context.js";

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

export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; grantId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) return reply({ error: "This request was not accepted." }, 403);
  let identity: Awaited<ReturnType<typeof authenticateNeonUser>>;
  try { identity = await authenticateNeonUser(request); }
  catch { return reply({ error: "Sign-in verification is temporarily unavailable." }, 503); }
  if (!identity) return reply({ error: "Sign in to continue." }, 401);
  if (identity.oauthClientId !== undefined) return reply({ error: "Only a first-party signed-in user can revoke external-agent access." }, 403);
  const { workspaceId, grantId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(grantId)) return reply({ error: "Valid workspace and grant identifiers are required." }, 400);
  try {
    const revoked = await withAuthenticatedWorkspaceTransaction({
      userSubject: identity.userSubject,
      tenantId: request.headers.get(TENANT_HEADER),
      workspaceId,
    }, (client, access) => revokeExternalAgentGrant(client, {
      tenantId: access.tenantId, workspaceId, actorSubject: identity!.userSubject, grantId,
    }));
    if (!revoked) return reply({ error: "The grant is unavailable, expired, already revoked, or belongs to another user." }, 409);
    return reply({ revoked: true });
  } catch (error) {
    if (error instanceof TenantSelectionError || error instanceof WorkspaceAccessError) return reply({ error: "The selected workspace is unavailable." }, 403);
    return reply({ error: "The external-agent grant could not be revoked." }, 503);
  }
}
