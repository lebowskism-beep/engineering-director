import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { hasActiveExternalAgentGrant } from "../../../../../../src/db/external-agent-grants.js";
import { ExternalAgentGrantRequiredError } from "../../../../../../src/auth/external-agent-grants.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../../../src/db/workspace-transaction";
import type { DatabaseTransactionClient } from "../../../../../../src/db/transaction";
import { TenantSelectionError } from "../../../../../../src/web/tenant-context";
import { createDurableOrchestrationStore } from "../../../../../../src/orchestration/durable-orchestration-store.js";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../../../src/security/read-bounded-request-text.js";

const TENANT_HEADER = "x-engineering-director-tenant";
const MAX_RESPONSE_BYTES = 100_000;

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
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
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

  try {
    const result = await withAuthenticatedWorkspaceTransaction({
      userSubject: identity.userSubject,
      tenantId: request.headers.get(TENANT_HEADER),
      workspaceId,
    }, async (client: DatabaseTransactionClient, access) => {
      if (identity.oauthClientId && !await hasActiveExternalAgentGrant(client, {
        tenantId: access.tenantId, workspaceId, actorSubject: identity.userSubject,
        oauthClientId: identity.oauthClientId, capability: "project.read",
      })) throw new ExternalAgentGrantRequiredError();
      const query = await client.query(
        `SELECT
           orchestration.id::text AS id,
           orchestration.project_name AS "projectName",
           orchestration.objective,
           orchestration.project_brief AS brief,
           orchestration.plan_snapshot AS "planSnapshot",
           orchestration.acceptance_criteria AS "acceptanceCriteria",
           orchestration.request_key AS "requestKey",
           orchestration.source_revision AS "sourceRevision",
           orchestration.plan_version AS "planVersion",
           orchestration.status,
           orchestration.max_concurrency AS "maxConcurrency",
           orchestration.created_at::text AS "createdAt",
           orchestration.updated_at::text AS "updatedAt",
           orchestration.started_at::text AS "startedAt",
           orchestration.completed_at::text AS "completedAt",
           COALESCE((
             SELECT jsonb_object_agg(counts.status, counts.total)
             FROM (
               SELECT task.status, count(*)::integer AS total
               FROM app.agent_tasks AS task
               WHERE task.tenant_id = orchestration.tenant_id
                 AND task.workspace_id = orchestration.workspace_id
                 AND task.orchestration_id = orchestration.id
               GROUP BY task.status
             ) AS counts
           ), '{}'::jsonb) AS "taskCounts"
         FROM app.agent_orchestrations AS orchestration
         WHERE orchestration.tenant_id = $1::uuid
           AND orchestration.workspace_id = $2::uuid
           AND orchestration.id = $3::uuid
           AND orchestration.project_name IS NOT NULL
         FOR SHARE OF orchestration`,
        [access.tenantId, workspaceId, orchestrationId],
      );
      const row = query.rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      const requiredStrings = ["id", "projectName", "objective", "requestKey", "planVersion", "status", "createdAt", "updatedAt"];
      if (
        requiredStrings.some((key) => typeof row[key] !== "string") ||
        row.id !== orchestrationId ||
        !row.brief || typeof row.brief !== "object" || Array.isArray(row.brief) ||
        !row.planSnapshot || typeof row.planSnapshot !== "object" || Array.isArray(row.planSnapshot) ||
        !Array.isArray(row.acceptanceCriteria) ||
        row.acceptanceCriteria.some((item) => typeof item !== "string") ||
        !row.taskCounts || typeof row.taskCounts !== "object" || Array.isArray(row.taskCounts) ||
        !Number.isInteger(row.maxConcurrency) || (row.maxConcurrency as number) < 1 || (row.maxConcurrency as number) > 32
      ) {
        throw new Error("Project-run retrieval returned an invalid record.");
      }
      const taskCounts: Record<string, number> = {};
      for (const [status, count] of Object.entries(row.taskCounts as Record<string, unknown>)) {
        if (!Number.isInteger(count) || (count as number) < 0) {
          throw new Error("Project-run task counts are invalid.");
        }
        taskCounts[status] = count as number;
      }
      const activityResult = await client.query(
        `SELECT event.id::text AS id,event.event_type AS "eventType",event.actor_kind AS "actorKind",
          event.from_status AS "fromStatus",event.to_status AS "toStatus",event.summary,event.occurred_at::text AS "occurredAt"
         FROM app.agent_orchestration_activity_events AS event
         WHERE event.tenant_id=$1::uuid AND event.workspace_id=$2::uuid AND event.orchestration_id=$3::uuid
         ORDER BY event.occurred_at DESC,event.id DESC LIMIT 50`,
        [access.tenantId,workspaceId,orchestrationId],
      );
      if(activityResult.rows.length>50) throw new Error("Project-run activity exceeded its bounded result size.");
      const activityEvents=activityResult.rows.map((event)=>{
        const item=event as Record<string,unknown>;
        if(typeof item.id!=="string" || !["orchestration.created","orchestration.status_changed"].includes(String(item.eventType))
          || item.actorKind!=="system" || typeof item.toStatus!=="string" || typeof item.summary!=="string"
          || item.summary.length<1 || item.summary.length>240 || typeof item.occurredAt!=="string" || !Number.isFinite(Date.parse(item.occurredAt))
          || (item.fromStatus!==null && typeof item.fromStatus!=="string")) throw new Error("Project-run activity returned an invalid event.");
        return {id:item.id,eventType:item.eventType,actorKind:item.actorKind,
          fromStatus:typeof item.fromStatus==="string"?item.fromStatus:null,toStatus:item.toStatus,summary:item.summary,occurredAt:item.occurredAt};
      });
      return {
        id: row.id,
        tenantId: access.tenantId,
        workspaceId,
        projectName: row.projectName,
        objective: row.objective,
        brief: row.brief,
        planSnapshot: row.planSnapshot,
        acceptanceCriteria: row.acceptanceCriteria,
        requestKey: row.requestKey,
        sourceRevision: typeof row.sourceRevision === "string" ? row.sourceRevision : null,
        planVersion: row.planVersion,
        status: row.status,
        maxConcurrency: row.maxConcurrency,
        taskCounts,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        startedAt: typeof row.startedAt === "string" ? row.startedAt : null,
        completedAt: typeof row.completedAt === "string" ? row.completedAt : null,
        activityEvents,
      };
    });

    if (!result) return privateJson({ error: "The project run was not found." }, { status: 404 });
    const payload = JSON.stringify({ projectRun: result });
    if (new TextEncoder().encode(payload).byteLength > MAX_RESPONSE_BYTES) {
      return privateJson({ error: "The project run is too large to return safely." }, { status: 413 });
    }
    return privateJson({ projectRun: result });
  } catch (error) {
    if (error instanceof ExternalAgentGrantRequiredError) return privateJson({ error: error.message }, { status: 403 });
    if (error instanceof WorkspaceAccessError) {
      return privateJson({ error: "The active workspace or project run was not found." }, { status: 404 });
    }
    if (error instanceof TenantSelectionError) {
      const status = error.code === "tenant_selection_required" ? 409
        : error.code === "invalid_tenant" ? 400 : 403;
      return privateJson({ error: error.message, code: error.code }, { status });
    }
    return privateJson({ error: "Project-run details could not be loaded." }, { status: 503 });
  }
}


/** Explicit user cancellation of a durable project run. */
export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; orchestrationId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) return privateJson({ error: "This request was not accepted." }, { status: 403 });
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateJson({ error: "A JSON cancellation action is required." }, { status: 415 });
  }
  let identity: Awaited<ReturnType<typeof authenticateNeonUser>>;
  try { identity = await authenticateNeonUser(request); }
  catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return privateJson({ error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." }, { status });
  }
  if (!identity) return privateJson({ error: "Sign in to continue." }, { status: 401 });
  const { workspaceId, orchestrationId } = await context.params;
  if (!validUuid(workspaceId) || !validUuid(orchestrationId)) {
    return privateJson({ error: "Valid workspace and orchestration identifiers are required." }, { status: 400 });
  }
  let body: unknown;
  try { body = JSON.parse(await readBoundedRequestText(request, 1_024)); }
  catch (error) {
    if (error instanceof RequestBodyTooLargeError) return privateJson({ error: "The cancellation request is too large." }, { status: 413 });
    return privateJson({ error: "The cancellation request is invalid." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 ||
      (body as { action?: unknown }).action !== "cancel") {
    return privateJson({ error: "The only supported project-run action is cancel." }, { status: 400 });
  }
  try {
    const tenantId = request.headers.get(TENANT_HEADER);
    if (!tenantId) {
      return privateJson({ error: "Select a tenant to continue.", code: "tenant_selection_required" }, { status: 409 });
    }
    const store = createDurableOrchestrationStore((work) =>
      withAuthenticatedWorkspaceTransaction(
        { userSubject: identity.userSubject, tenantId, workspaceId },
        async (client) => {
          if (identity.oauthClientId && !await hasActiveExternalAgentGrant(client, {
            tenantId, workspaceId, actorSubject: identity.userSubject,
            oauthClientId: identity.oauthClientId, capability: "project.control",
          })) throw new ExternalAgentGrantRequiredError();
          return work(client);
        },
      ),
    );
    const result = await store.cancelProjectRun({ orchestrationId, tenantId, workspaceId, userSubject: identity.userSubject });
    if (result.kind === "not-found") return privateJson({ error: "The active workspace or project run was not found." }, { status: 404 });
    if (result.kind === "already-terminal") return privateJson({ error: "The project run is already terminal.", status: result.status }, { status: 409 });
    return privateJson({ status: "cancelled", cancelledTaskCount: result.cancelledTaskCount });
  } catch (error) {
    if (error instanceof ExternalAgentGrantRequiredError) return privateJson({ error: error.message }, { status: 403 });
    if (error instanceof WorkspaceAccessError) return privateJson({ error: "The active workspace or project run was not found." }, { status: 404 });
    if (error instanceof TenantSelectionError) {
      const status = error.code === "tenant_selection_required" ? 409 : error.code === "invalid_tenant" ? 400 : 403;
      return privateJson({ error: error.message, code: error.code }, { status });
    }
    const message = error instanceof Error ? error.message : "";
    if (message.includes("Viewer membership cannot modify")) return privateJson({ error: "Viewer membership cannot cancel project runs." }, { status: 403 });
    if (message.includes("active workspace membership")) return privateJson({ error: "The active workspace or project run was not found." }, { status: 404 });
    return privateJson({ error: "The project run could not be cancelled." }, { status: 503 });
  }
}