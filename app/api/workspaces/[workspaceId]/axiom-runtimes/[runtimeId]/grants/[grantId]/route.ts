import { authenticateNeonUser } from "../../../../../../../../src/auth/neon-managed-auth.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../../../../../src/db/workspace-transaction.js";
import { TenantSelectionError } from "../../../../../../../../src/web/tenant-context.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  return Response.json(body, { ...init, headers });
}

function sameOriginOrNativeBearer(request: Request): boolean {
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  if (/^Bearer\s+[^\s]+$/i.test(authorization)) return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function tenantError(error: unknown): Response | null {
  if (error instanceof TenantSelectionError) {
    const status = error.code === "tenant_selection_required" ? 409
      : error.code === "invalid_tenant" ? 400 : 403;
    return privateJson({ error: error.message, code: error.code }, { status });
  }
  if (error instanceof WorkspaceAccessError) {
    return privateJson({ error: "You do not have access to an active workspace in this organization." }, { status: 403 });
  }
  return null;
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; runtimeId: string; grantId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const { workspaceId, runtimeId, grantId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(runtimeId) || !UUID.test(grantId)) {
    return privateJson({ error: "Valid workspace, runtime and grant identifiers are required." }, { status: 400 });
  }

  let identity;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return privateJson({ error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." }, { status });
  }
  if (!identity) return privateJson({ error: "Sign in to continue." }, { status: 401 });
  if (identity.oauthClientId !== undefined) {
    return privateJson({ error: "External OAuth clients cannot manage Axiom runtimes." }, { status: 403 });
  }

  try {
    const result = await withAuthenticatedWorkspaceTransaction(
      {
        userSubject: identity.userSubject,
        tenantId: request.headers.get(TENANT_HEADER),
        workspaceId,
      },
      async (client, access) => {
        if (access.role !== "owner" && access.role !== "admin") return { kind: "forbidden" as const };
        const revoked = await client.query(
          `SELECT grant_id::text AS "grantId",
                  runtime_id::text AS "runtimeId",
                  status,
                  revoked_at::text AS "revokedAt"
           FROM axiom_private.operator_revoke_workspace_grant($1::uuid, $2::uuid, $3::uuid)`,
          [access.tenantId, access.workspaceId, grantId],
        );
        const row = revoked.rows[0] as Record<string, unknown> | undefined;
        if (!row || row.grantId !== grantId || row.runtimeId !== runtimeId || row.status !== "revoked") {
          throw new Error("Axiom grant revocation returned an invalid result.");
        }
        return { kind: "revoked" as const, grantId: row.grantId, runtimeId: row.runtimeId, revokedAt: row.revokedAt };
      },
    );
    if (result.kind === "forbidden") {
      return privateJson({ error: "Only workspace owners and admins can revoke Axiom workspace grants." }, { status: 403 });
    }
    return privateJson({ revoked: true, grant: result }, { status: 200 });
  } catch (error) {
    const mapped = tenantError(error);
    if (mapped) return mapped;
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "An active workspace owner or admin is required." }, { status: 403 });
    if (code === "P0002") return privateJson({ error: "The Axiom workspace grant was not found." }, { status: 404 });
    return privateJson({ error: "The Axiom workspace grant could not be revoked." }, { status: 503 });
  }
}
