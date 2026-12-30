import { authenticateNeonUser } from "../../../../../src/auth/neon-managed-auth";
import { ExternalAgentGrantRequiredError } from "../../../../../src/auth/external-agent-grants";
import { hasActiveExternalAgentGrant } from "../../../../../src/db/external-agent-grants";
import {
  withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError,
} from "../../../../../src/db/workspace-transaction";
import { TenantSelectionError } from "../../../../../src/web/tenant-context";

const TENANT_HEADER = "x-engineering-director-tenant";
const MAX_ORCHESTRATIONS = 10;
const MAX_TASKS_PER_ORCHESTRATION = 20;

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
    return privateJson({
      error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable.",
    }, { status });
  }
  if (!identity) return privateJson({ error: "Sign in to continue." }, { status: 401 });

  const { workspaceId } = await context.params;
  if (!validUuid(workspaceId)) {
    return privateJson({ error: "A valid workspace identifier is required." }, { status: 400 });
  }

  try {
    const result = await withAuthenticatedWorkspaceTransaction(
      { userSubject: identity.userSubject, tenantId: request.headers.get(TENANT_HEADER), workspaceId },
      async (client, access) => {
        if (identity.oauthClientId !== undefined && !await hasActiveExternalAgentGrant(client, {
          tenantId: access.tenantId,
          workspaceId,
          actorSubject: identity.userSubject,
          oauthClientId: identity.oauthClientId,
          capability: "project.read",
        })) throw new ExternalAgentGrantRequiredError();
        const rows = await client.query(
          `SELECT
             orchestration.id::text AS id,
             orchestration.project_name AS "projectName",
             orchestration.status,
             orchestration.created_at::text AS "createdAt",
             orchestration.started_at::text AS "startedAt",
             orchestration.completed_at::text AS "completedAt",
             (
               SELECT count(*)::integer
               FROM app.agent_tasks AS count_task
               WHERE count_task.tenant_id = orchestration.tenant_id
                 AND count_task.workspace_id = orchestration.workspace_id
                 AND count_task.orchestration_id = orchestration.id
             ) AS "taskCount",
             (
               SELECT count(*)::integer
               FROM app.agent_tasks AS active_task
               WHERE active_task.tenant_id = orchestration.tenant_id
                 AND active_task.workspace_id = orchestration.workspace_id
                 AND active_task.orchestration_id = orchestration.id
                 AND active_task.status = 'running'
             ) AS "runningTaskCount",
             (
               SELECT count(*)::integer
               FROM app.agent_tasks AS ready_task
               WHERE ready_task.tenant_id = orchestration.tenant_id
                 AND ready_task.workspace_id = orchestration.workspace_id
                 AND ready_task.orchestration_id = orchestration.id
                 AND ready_task.status = 'ready'
             ) AS "readyTaskCount",
             COALESCE((
               SELECT jsonb_agg(
                 jsonb_build_object(
                   'id', task_page.id,
                   'role', task_page.role,
                   'status', task_page.status,
                   'attemptCount', task_page.attempt_count,
                   'maxAttempts', task_page.max_attempts
                 )
                 ORDER BY
                   CASE task_page.status
                     WHEN 'running' THEN 0
                     WHEN 'waiting-for-approval' THEN 1
                     WHEN 'ready' THEN 2
                     WHEN 'queued' THEN 3
                     ELSE 4
                   END,
                   task_page.id
               )
               FROM (
                 SELECT task.id::text AS id, task.role, task.status,
                        task.attempt_count, task.max_attempts
                 FROM app.agent_tasks AS task
                 WHERE task.tenant_id = orchestration.tenant_id
                   AND task.workspace_id = orchestration.workspace_id
                   AND task.orchestration_id = orchestration.id
                 ORDER BY
                   CASE task.status
                     WHEN 'running' THEN 0
                     WHEN 'waiting-for-approval' THEN 1
                     WHEN 'ready' THEN 2
                     WHEN 'queued' THEN 3
                     ELSE 4
                   END,
                   task.id
                 LIMIT $3
               ) AS task_page
             ), '[]'::jsonb) AS tasks
           FROM app.agent_orchestrations AS orchestration
           WHERE orchestration.tenant_id = $1::uuid
             AND orchestration.workspace_id = $2::uuid
           ORDER BY orchestration.created_at DESC, orchestration.id DESC
           LIMIT $4`,
          [access.tenantId, workspaceId, MAX_TASKS_PER_ORCHESTRATION, MAX_ORCHESTRATIONS],
        );
        return { orchestrations: rows.rows };
    });

    const orchestrations = result.orchestrations.map((value) => {
      const row = value as Record<string, unknown>;
      const tasks = Array.isArray(row.tasks) ? row.tasks : [];
      if (
        typeof row.id !== "string" ||
        !["queued", "running", "waiting_for_approval", "succeeded", "failed", "cancelled"].includes(String(row.status)) ||
        typeof row.createdAt !== "string" ||
        typeof row.taskCount !== "number" ||
        typeof row.readyTaskCount !== "number" ||
        row.readyTaskCount < 0 ||
        typeof row.runningTaskCount !== "number" ||
        row.runningTaskCount < 0 ||
        tasks.length > MAX_TASKS_PER_ORCHESTRATION
      ) {
        throw new Error("Workspace orchestration returned an invalid record.");
      }
      const safeTasks = tasks.map((value) => {
        const task = value as Record<string, unknown>;
        if (
          typeof task.id !== "string" ||
          typeof task.role !== "string" ||
          !["queued", "ready", "running", "waiting-for-approval", "succeeded", "failed", "blocked", "cancelled", "timed-out"].includes(String(task.status)) ||
          typeof task.attemptCount !== "number" ||
          typeof task.maxAttempts !== "number"
        ) {
          throw new Error("Workspace orchestration returned an invalid task.");
        }
        return {
          id: task.id,
          role: task.role,
          status: task.status,
          attemptCount: task.attemptCount,
          maxAttempts: task.maxAttempts,
        };
      });
      return {
        id: row.id,
        projectName: typeof row.projectName === "string" ? row.projectName : null,
        status: row.status === "running"
          ? row.runningTaskCount > 0 ? "running" : row.readyTaskCount > 0 ? "ready" : "queued"
          : row.status,
        createdAt: row.createdAt,
        ...(typeof row.startedAt === "string" ? { startedAt: row.startedAt } : {}),
        ...(typeof row.completedAt === "string" ? { completedAt: row.completedAt } : {}),
        taskCount: row.taskCount,
        tasks: safeTasks,
        tasksTruncated: row.taskCount > safeTasks.length,
      };
    });

    return privateJson({
      orchestrations,
      limits: { orchestrations: MAX_ORCHESTRATIONS, tasksPerOrchestration: MAX_TASKS_PER_ORCHESTRATION },
    });
  } catch (error) {
    if (error instanceof ExternalAgentGrantRequiredError) return privateJson({ error: "The connected application has not been granted project-read permission." }, { status: 403 });
    if (error instanceof WorkspaceAccessError) return privateJson({ error: "The active workspace was not found." }, { status: 404 });
    return tenantErrorResponse(error) ??
      privateJson({ error: "Workspace orchestration status could not be loaded." }, { status: 503 });
  }
}
