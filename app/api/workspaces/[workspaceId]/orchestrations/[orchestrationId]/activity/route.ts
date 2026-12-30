import { authenticateNeonUser } from "../../../../../../../src/auth/neon-managed-auth";
import { ExternalAgentGrantRequiredError } from "../../../../../../../src/auth/external-agent-grants";
import { hasActiveExternalAgentGrant } from "../../../../../../../src/db/external-agent-grants";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../../../../src/db/workspace-transaction";
import type { DatabaseTransactionClient } from "../../../../../../../src/db/transaction";
import { TenantSelectionError } from "../../../../../../../src/web/tenant-context";

const TENANT_HEADER = "x-engineering-director-tenant";
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 50;

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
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

function tenantErrorResponse(error: unknown): Response | null {
  if (!(error instanceof TenantSelectionError)) return null;
  const status = error.code === "tenant_selection_required" ? 409
    : error.code === "invalid_tenant" ? 400 : 403;
  return privateJson({ error: error.message, code: error.code }, { status });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string; orchestrationId: string }> },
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
    return privateJson({
      error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable.",
    }, { status });
  }
  if (!identity) return privateJson({ error: "Sign in to continue." }, { status: 401 });

  const { workspaceId, orchestrationId } = await context.params;
  if (!validUuid(workspaceId) || !validUuid(orchestrationId)) {
    return privateJson({ error: "Valid workspace and orchestration identifiers are required." }, { status: 400 });
  }

  const url = new URL(request.url);
  const after = url.searchParams.get("after");
  if (after !== null && (!/^[1-9][0-9]{0,18}$/.test(after) || BigInt(after) > 9223372036854775807n)) {
    return privateJson({ error: "The activity cursor is invalid." }, { status: 400 });
  }
  const limitValue = url.searchParams.get("limit");
  const limit = limitValue === null ? DEFAULT_LIMIT : Number(limitValue);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT || (limitValue !== null && !/^\d{1,2}$/.test(limitValue))) {
    return privateJson({ error: "The activity page size must be between 1 and 50." }, { status: 400 });
  }

  try {
    const result = await withAuthenticatedWorkspaceTransaction({
      userSubject: identity.userSubject,
      tenantId: request.headers.get(TENANT_HEADER),
      workspaceId,
    }, async (client: DatabaseTransactionClient, access) => {
      if (identity.oauthClientId !== undefined && !await hasActiveExternalAgentGrant(client, {
        tenantId: access.tenantId,
        workspaceId,
        actorSubject: identity.userSubject,
        oauthClientId: identity.oauthClientId,
        capability: "project.read",
      })) throw new ExternalAgentGrantRequiredError();
      const orchestration = await client.query(
        `SELECT id
         FROM app.agent_orchestrations
         WHERE tenant_id = $1::uuid
           AND workspace_id = $2::uuid
           AND id = $3::uuid
         LIMIT 1`,
        [access.tenantId, workspaceId, orchestrationId],
      );
      if (orchestration.rowCount !== 1) return { kind: "not-found" as const };

      const events = await client.query(
        `SELECT
           id::text AS id,
           task_id::text AS "taskId",
           event_type AS "eventType",
           actor_kind AS "actorKind",
           actor_ref AS "actorRef",
           from_status AS "fromStatus",
           to_status AS "toStatus",
           summary,
           details,
           occurred_at::text AS "occurredAt"
         FROM app.agent_task_activity_events
         WHERE tenant_id = $1::uuid
           AND workspace_id = $2::uuid
           AND orchestration_id = $3::uuid
           AND ($4::bigint IS NULL OR id > $4::bigint)
         ORDER BY id ASC
         LIMIT $5`,
        [access.tenantId, workspaceId, orchestrationId, after, limit + 1],
      );
      const hasMore = events.rows.length > limit;
      const page = events.rows.slice(0, limit).map((value) => {
        const row = value as Record<string, unknown>;
        if (
          typeof row.id !== "string" ||
          typeof row.taskId !== "string" ||
          !["task.created", "task.status_changed"].includes(String(row.eventType)) ||
          !["system", "worker"].includes(String(row.actorKind)) ||
          typeof row.toStatus !== "string" ||
          typeof row.summary !== "string" ||
          typeof row.occurredAt !== "string" ||
          typeof row.details !== "object" || row.details === null || Array.isArray(row.details)
        ) {
          throw new Error("Task activity returned an invalid record.");
        }
        return {
          id: row.id,
          taskId: row.taskId,
          eventType: row.eventType,
          actor: {
            kind: row.actorKind,
            ...(typeof row.actorRef === "string" ? { ref: row.actorRef } : {}),
          },
          ...(typeof row.fromStatus === "string" ? { fromStatus: row.fromStatus } : {}),
          toStatus: row.toStatus,
          summary: row.summary,
          details: row.details,
          occurredAt: row.occurredAt,
        };
      });
      return {
        kind: "ok" as const,
        events: page,
        nextCursor: hasMore && page.length > 0 ? page[page.length - 1]!.id : null,
        hasMore,
      };
    });

    if (result.kind === "not-found") {
      return privateJson({ error: "The active workspace or orchestration was not found." }, { status: 404 });
    }
    return privateJson({
      events: result.events,
      page: { limit, hasMore: result.hasMore, nextCursor: result.nextCursor },
    });
  } catch (error) {
    if (error instanceof ExternalAgentGrantRequiredError) return privateJson({ error: "The connected application has not been granted project-read permission." }, { status: 403 });
    if (error instanceof WorkspaceAccessError) {
      return privateJson({ error: "The active workspace or orchestration was not found." }, { status: 404 });
    }
    return tenantErrorResponse(error) ??
      privateJson({ error: "Task activity could not be loaded." }, { status: 503 });
  }
}
