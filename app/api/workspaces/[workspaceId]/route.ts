import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth";
import { withAuthenticatedTenantTransaction } from "../../../../src/db/tenant-transaction";
import { setDatabaseTransactionIdentityContext } from "../../../../src/db/transaction";
import { TenantSelectionError } from "../../../../src/web/tenant-context";

const TENANT_HEADER = "x-engineering-director-tenant";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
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

function validWorkspaceId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }

  let identity: Awaited<ReturnType<typeof authenticateNeonUser>>;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return privateJson({ error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." }, { status });
  }
  if (!identity) return privateJson({ error: "Sign in to continue." }, { status: 401 });
  if (identity.oauthClientId !== undefined) return privateJson({ error: "External OAuth clients cannot archive workspaces." }, { status: 403 });

  const { workspaceId } = await context.params;
  if (!validWorkspaceId(workspaceId)) {
    return privateJson({ error: "A valid workspace identifier is required." }, { status: 400 });
  }

  try {
    const result = await withAuthenticatedTenantTransaction(
      { userSubject: identity.userSubject, tenantId: request.headers.get(TENANT_HEADER) },
      async (client, membership) => {
      if (membership.role !== "owner" && membership.role !== "admin") {
        return { kind: "forbidden" as const };
      }

      const selected = await client.query(
        `SELECT workspace.status,
                workspace.repository_url AS "repositoryUrl",
                workspace.active_operation_id AS "activeOperationId"
         FROM app.workspaces AS workspace
         INNER JOIN app.tenant_memberships AS membership
           ON membership.tenant_id = workspace.tenant_id
         INNER JOIN app.tenants AS tenant
           ON tenant.id = workspace.tenant_id
         WHERE workspace.tenant_id = $1::uuid
           AND workspace.id = $2::uuid
           AND membership.user_subject = $3
           AND membership.status = 'active'
           AND tenant.status = 'active'
         FOR UPDATE OF workspace`,
        [membership.tenantId, workspaceId, identity.userSubject],
      );
      const row = selected.rows[0] as {
        status?: unknown;
        repositoryUrl?: unknown;
        activeOperationId?: unknown;
      } | undefined;
      if (!row) return { kind: "not-found" as const };
      if (row.status === "archived") return { kind: "archived" as const };
      if (row.status !== "active" && row.status !== "quarantined") {
        return { kind: "conflict" as const };
      }
      if (row.activeOperationId !== null) {
        return { kind: "busy" as const };
      }

      // Archival is the only operation allowed to inspect a quarantined
      // workspace. The signed purpose is checked by the database verifier.
      await setDatabaseTransactionIdentityContext(client, {
        kind: "tenant",
        userSubject: identity.userSubject,
        tenantId: membership.tenantId,
        workspaceId,
        purpose: "archive",
      });

      // The workspace operation pointer does not cover every durable execution
      // path. Check task DAGs, operation ledger entries, and pending approvals
      // before archiving so queued/running work is not orphaned.
      const activity = await client.query(
        `SELECT
           EXISTS (
             SELECT 1 FROM app.agent_tasks
             WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
               AND status IN ('queued', 'ready', 'running', 'waiting-for-approval')
           ) AS "hasActiveTasks",
           EXISTS (
             SELECT 1 FROM app.operations
             WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
               AND status IN ('pending', 'running', 'needs_reconciliation')
           ) AS "hasActiveOperations",
           EXISTS (
             SELECT 1 FROM app.approvals
             WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
               AND decision = 'pending'
           ) AS "hasPendingApprovals"`,
        [membership.tenantId, workspaceId],
      );
      const activityRow = activity.rows[0] as {
        hasActiveTasks?: unknown;
        hasActiveOperations?: unknown;
        hasPendingApprovals?: unknown;
      } | undefined;
      if (
        activityRow?.hasActiveTasks !== false ||
        activityRow?.hasActiveOperations !== false ||
        activityRow?.hasPendingApprovals !== false
      ) {
        return { kind: "busy" as const };
      }

      const archived = await client.query(
        `UPDATE app.workspaces
         SET status = 'archived', updated_at = now()
         WHERE tenant_id = $1::uuid
           AND id = $2::uuid
           AND status IN ('active', 'quarantined')
           AND active_operation_id IS NULL
         RETURNING id`,
        [membership.tenantId, workspaceId],
      );
      if (archived.rowCount !== 1) return { kind: "busy" as const };

      await client.query(
        `INSERT INTO app.audit_events (
           tenant_id, actor_subject, workspace_id, event_type, details
         ) VALUES (
           $1::uuid, $2, $3::uuid, 'workspace.archived',
           jsonb_build_object('repositoryUrl', $4::text)
         )`,
        [membership.tenantId, identity.userSubject, workspaceId, String(row.repositoryUrl ?? "")],
      );
      return { kind: "archived" as const };
    });

    if (result.kind === "forbidden") return privateJson({ error: "Only organization owners and admins can delete workspaces." }, { status: 403 });
    if (result.kind === "not-found") return privateJson({ error: "Workspace not found in the selected organization." }, { status: 404 });
    if (result.kind === "busy") return privateJson({ error: "This workspace has an active operation. Wait for it to finish before deleting the workspace." }, { status: 409 });
    if (result.kind === "conflict") return privateJson({ error: "This workspace cannot be deleted in its current state." }, { status: 409 });
    return privateJson({ workspaceId, status: "archived" });
  } catch (error) {
    if (error instanceof TenantSelectionError) {
      const status = error.code === "tenant_selection_required" ? 409
        : error.code === "invalid_tenant" ? 400 : 403;
      return privateJson({ error: error.message, code: error.code }, { status });
    }
    return privateJson({ error: "The workspace could not be deleted." }, { status: 503 });
  }
}
