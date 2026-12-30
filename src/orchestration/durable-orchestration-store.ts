import { createHash } from "node:crypto";
import { isValidTenantId } from "../db/tenant-memberships.js";
import { findWorkspaceAccess, getWorkspaceDatabaseRevisionState } from "../db/workspaces.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import type {
  OrchestrationTask,
  SpecialistRole,
  TaskGraph,
  TaskStatus,
} from "./task-graph.js";
import {
  retryTask,
  transitionTask,
  validateTaskGraph,
} from "./task-graph.js";

export type OrchestrationTransactionRunner = <T>(
  work: (client: DatabaseTransactionClient) => Promise<T>,
) => Promise<T>;

export interface CreateOrchestrationInput {
  id: string;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  maxConcurrency: number;
  planVersion: string;
  tasks: OrchestrationTask[];
  /** Optional first-class project-run metadata persisted with the task graph in one transaction. */
  projectRun?: {
    projectName: string;
    objective: string;
    brief: Record<string, unknown>;
    planSnapshot: Record<string, unknown>;
    acceptanceCriteria: string[];
    idempotencyKey: string;
    sourceRevision?: string | null;
  };
  /** Optional transactional guard used when creating work against a stable repository snapshot. */
  expectedRepository?: string;
  requireStableWorkspace?: boolean;
}

export interface ClaimReadyTasksInput {
  orchestrationId: string;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  workerId: string;
  limit?: number;
  leaseDurationMs?: number;
}

export interface TransitionOrchestrationTaskInput {
  taskId: string;
  orchestrationId: string;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  expectedStatus: TaskStatus;
  nextStatus: TaskStatus;
  leaseToken?: string;
  errorCode?: string;
}

export interface RetryOrchestrationTaskInput {
  taskId: string;
  orchestrationId: string;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
}

export interface RecoverExpiredTaskLeasesInput {
  orchestrationId: string;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  limit?: number;
}

export interface RenewTaskLeaseInput {
  taskId: string;
  orchestrationId: string;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  workerId: string;
  leaseToken: string;
  leaseDurationMs?: number;
}

export interface GetProjectRunInput {
  orchestrationId: string;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
}

export interface CancelProjectRunInput {
  orchestrationId: string;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
}

export type CancelProjectRunResult =
  | { kind: "cancelled"; cancelledTaskCount: number }
  | { kind: "already-terminal"; status: string }
  | { kind: "not-found" };

export interface ListProjectRunsInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  limit: number;
}

export interface ProjectRunSummary {
  id: string;
  projectName: string;
  objective: string;
  status: string;
  taskCounts: Record<string, number>;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface ProjectRunRecord {
  id: string;
  tenantId: string;
  workspaceId: string;
  projectName: string;
  objective: string;
  brief: Record<string, unknown>;
  planSnapshot: Record<string, unknown>;
  acceptanceCriteria: string[];
  requestKey: string;
  sourceRevision: string | null;
  planVersion: string;
  status: string;
  maxConcurrency: number;
  taskCounts: Record<string, number>;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface CreateOrchestrationResult {
  orchestrationId: string;
  created: boolean;
  status: string;
}

export interface DurableOrchestrationStore {
  /** Creates a run or returns the existing run for an identical idempotency key and payload. */
  create(input: CreateOrchestrationInput): Promise<CreateOrchestrationResult>;
  getProjectRun(input: GetProjectRunInput): Promise<ProjectRunRecord | null>;
  listProjectRuns(input: ListProjectRunsInput): Promise<ProjectRunSummary[]>;
  cancelProjectRun(input: CancelProjectRunInput): Promise<CancelProjectRunResult>;
  claimReadyTasks(input: ClaimReadyTasksInput): Promise<OrchestrationTask[]>;
  transitionTask(input: TransitionOrchestrationTaskInput): Promise<OrchestrationTask | null>;
  retryTask(input: RetryOrchestrationTaskInput): Promise<OrchestrationTask | null>;
  recoverExpiredTaskLeases(input: RecoverExpiredTaskLeasesInput): Promise<string[]>;
  renewTaskLease(input: RenewTaskLeaseInput): Promise<string | null>;
}

interface TaskRow {
  id: string;
  orchestrationId: string;
  tenantId: string;
  projectId: string;
  role: SpecialistRole;
  objective: string;
  acceptanceCriteria: string[];
  dependencies: string[];
  status: TaskStatus;
  attemptCount: number;
  maxAttempts: number;
  retryable: boolean;
  idempotencyKey: string;
  modelPolicy: OrchestrationTask["modelPolicy"];
  executionTarget: "provider" | "local_worker";
  assignedProvider: string | null;
  assignedModel: string | null;
  leaseOwner: string | null;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
}

const TERMINAL_TASK_STATUSES = new Set<TaskStatus>([
  "succeeded", "failed", "blocked", "cancelled", "timed-out",
]);

function canonicalizeForFingerprint(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeForFingerprint);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalizeForFingerprint(item)]),
    );
  }
  return value;
}

function createProjectRunFingerprint(input: CreateOrchestrationInput): string {
  if (!input.projectRun) throw new Error("Project-run metadata is required for fingerprinting.");
  const taskIndexes = new Map(input.tasks.map((task, index) => [task.id, index]));
  const canonicalPayload = canonicalizeForFingerprint({
    planVersion: input.planVersion,
    maxConcurrency: input.maxConcurrency,
    projectRun: input.projectRun,
    tasks: input.tasks.map((task) => ({
      role: task.role,
      objective: task.objective,
      acceptanceCriteria: task.acceptanceCriteria,
      dependencies: task.dependencies.map((id) => taskIndexes.get(id)).sort((a, b) => (a ?? -1) - (b ?? -1)),
      maxAttempts: task.maxAttempts,
      retryable: task.retryable,
      idempotencyKey: task.idempotencyKey,
      modelPolicy: task.modelPolicy,
      executionTarget: task.executionTarget ?? "provider",
      assignedModel: task.assignedModel ?? null,
    })),
  });
  return createHash("sha256").update(JSON.stringify(canonicalPayload)).digest("hex");
}

function validateScope(tenantId: string, workspaceId: string, userSubject: string): void {
  if (!isValidTenantId(tenantId) || !isValidTenantId(workspaceId)) {
    throw new Error("Orchestration requires valid tenant and workspace IDs.");
  }
  if (
    typeof userSubject !== "string" ||
    userSubject.length < 1 ||
    userSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(userSubject)
  ) {
    throw new Error("Orchestration requires a valid authenticated user subject.");
  }
}

function mapTask(row: TaskRow): OrchestrationTask {
  return {
    id: row.id,
    orchestrationId: row.orchestrationId,
    tenantId: row.tenantId,
    projectId: row.projectId,
    role: row.role,
    objective: row.objective,
    acceptanceCriteria: row.acceptanceCriteria,
    dependencies: row.dependencies,
    status: row.status,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    retryable: row.retryable,
    idempotencyKey: row.idempotencyKey,
    modelPolicy: row.modelPolicy,
    executionTarget: row.executionTarget ?? "provider",
    ...(row.assignedProvider && row.assignedModel
      ? { assignedModel: { provider: row.assignedProvider, model: row.assignedModel } }
      : {}),
    ...(row.leaseOwner && row.leaseToken && row.leaseExpiresAt
      ? { lease: { workerId: row.leaseOwner, token: row.leaseToken, expiresAt: row.leaseExpiresAt } }
      : {}),
  };
}

const TASK_SELECT = `SELECT
  task.id::text AS id,
  task.orchestration_id::text AS "orchestrationId",
  task.tenant_id::text AS "tenantId",
  task.workspace_id::text AS "projectId",
  task.role,
  task.objective,
  task.acceptance_criteria AS "acceptanceCriteria",
  COALESCE((
    SELECT jsonb_agg(dependency.depends_on_task_id::text ORDER BY dependency.depends_on_task_id)
    FROM app.agent_task_dependencies AS dependency
    WHERE dependency.tenant_id = task.tenant_id
      AND dependency.workspace_id = task.workspace_id
      AND dependency.orchestration_id = task.orchestration_id
      AND dependency.task_id = task.id
  ), '[]'::jsonb) AS dependencies,
  task.status,
  task.attempt_count AS "attemptCount",
  task.max_attempts AS "maxAttempts",
  task.retryable,
  task.idempotency_key AS "idempotencyKey",
  task.model_policy AS "modelPolicy",
  task.execution_target AS "executionTarget",
  task.assigned_provider AS "assignedProvider",
  task.assigned_model AS "assignedModel",
  task.lease_owner AS "leaseOwner",
  task.lease_token::text AS "leaseToken",
  task.lease_expires_at::text AS "leaseExpiresAt"
FROM app.agent_tasks AS task`;

async function requireWorkspaceWriteAccess(
  client: DatabaseTransactionClient,
  tenantId: string,
  workspaceId: string,
  userSubject: string,
): Promise<void> {
  const access = await findWorkspaceAccess(client, tenantId, workspaceId, userSubject);
  if (!access || access.status !== "active") {
    throw new Error("An active workspace membership is required for orchestration.");
  }
  if (access.role === "viewer") {
    throw new Error("Viewer membership cannot modify orchestration.");
  }
}

/**
 * Canonical orchestration mutation lock order: orchestration row before any
 * task row. Cancellation and scheduler claims already follow this order.
 * Recovery, retry and task completion must do the same before refreshing the
 * orchestration aggregate, otherwise task-first paths can deadlock with
 * orchestration-first paths.
 */
async function lockOrchestrationForMutation(
  client: DatabaseTransactionClient,
  tenantId: string,
  workspaceId: string,
  orchestrationId: string,
): Promise<boolean> {
  const result = await client.query(
    `SELECT id
     FROM app.agent_orchestrations
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
     FOR UPDATE`,
    [tenantId, workspaceId, orchestrationId],
  );
  return result.rows.length === 1;
}

export async function refreshOrchestrationStatus(
  client: DatabaseTransactionClient,
  tenantId: string,
  workspaceId: string,
  orchestrationId: string,
): Promise<void> {
  const result = await client.query(
    `SELECT status FROM app.agent_tasks
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND orchestration_id = $3::uuid`,
    [tenantId, workspaceId, orchestrationId],
  );
  const statuses = result.rows.map((row) => (row as { status: TaskStatus }).status);
  if (statuses.length === 0) return;
  let next: "queued" | "running" | "waiting_for_approval" | "succeeded" | "failed" | "cancelled";
  let completed = false;
  if (statuses.every((status) => TERMINAL_TASK_STATUSES.has(status))) {
    completed = true;
    next = statuses.every((status) => status === "succeeded")
      ? "succeeded"
      : statuses.some((status) => status === "cancelled")
        ? "cancelled"
        : "failed";
  } else if (statuses.includes("waiting-for-approval")) {
    next = "waiting_for_approval";
  } else if (statuses.some((status) => status === "running" || status === "ready")) {
    next = "running";
  } else {
    next = "queued";
  }
  await client.query(
    `UPDATE app.agent_orchestrations
     SET status = $4,
         started_at = CASE WHEN $4 <> 'queued' AND started_at IS NULL THEN now() ELSE started_at END,
         completed_at = CASE WHEN $5 THEN now() ELSE NULL END
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid`,
    [tenantId, workspaceId, orchestrationId, next, completed],
  );
}

export function createDurableOrchestrationStore(
  withTransaction: OrchestrationTransactionRunner,
): DurableOrchestrationStore {
  return {
    async cancelProjectRun(input): Promise<CancelProjectRunResult> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (!isValidTenantId(input.orchestrationId)) {
        throw new Error("Orchestration ID must be a UUID.");
      }
      return withTransaction(async (client) => {
        await requireWorkspaceWriteAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        const selected = await client.query(
          `SELECT status
           FROM app.agent_orchestrations
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
           FOR UPDATE`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        const current = selected.rows[0] as { status?: unknown } | undefined;
        if (!current || typeof current.status !== "string") return { kind: "not-found" };
        if (!["queued", "running", "waiting_for_approval"].includes(current.status)) {
          return { kind: "already-terminal", status: current.status };
        }

        // Canonical cancellation lock order mirrors worker claim/renew/result:
        // orchestration -> workspace -> task -> grant -> worker -> job -> attempt.
        await client.query(
          `SELECT id FROM app.workspaces
           WHERE tenant_id = $1::uuid AND id = $2::uuid
           FOR UPDATE`,
          [input.tenantId, input.workspaceId],
        );
        await client.query(
          `SELECT id FROM app.agent_tasks
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid
           ORDER BY id
           FOR UPDATE`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        await client.query(
          `UPDATE app.local_worker_execution_grants
           SET revoked_at = now()
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid
             AND consumed_at IS NULL AND revoked_at IS NULL`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        await client.query(
          `SELECT worker.id
           FROM app.local_workers AS worker
           INNER JOIN app.local_worker_jobs AS job
             ON job.tenant_id = worker.tenant_id
            AND job.workspace_id = worker.workspace_id
            AND job.lease_worker_id = worker.id
           WHERE job.tenant_id = $1::uuid
             AND job.workspace_id = $2::uuid
             AND job.orchestration_id = $3::uuid
             AND job.status = 'leased'
           ORDER BY worker.id
           FOR UPDATE OF worker`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        await client.query(
          `SELECT id FROM app.local_worker_jobs
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid
             AND status IN ('queued', 'leased')
           ORDER BY id
           FOR UPDATE`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        await client.query(
          `SELECT attempt.id
           FROM app.local_worker_job_attempts AS attempt
           INNER JOIN app.local_worker_jobs AS job
             ON job.tenant_id = attempt.tenant_id
            AND job.workspace_id = attempt.workspace_id
            AND job.id = attempt.job_id
           WHERE job.tenant_id = $1::uuid
             AND job.workspace_id = $2::uuid
             AND job.orchestration_id = $3::uuid
             AND attempt.status = 'leased'
           ORDER BY attempt.id
           FOR UPDATE OF attempt`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );

        // The database trigger records a user actor only when this transaction
        // also carries a matching, verified signed workspace identity.
        await client.query(
          "SELECT set_config('app.orchestration_actor_kind', 'user', true)",
        );
        const cancelledAttempts = await client.query(
          `UPDATE app.local_worker_job_attempts AS attempt
           SET status = 'cancelled', completed_at = now()
           FROM app.local_worker_jobs AS job
           WHERE job.tenant_id = $1::uuid
             AND job.workspace_id = $2::uuid
             AND job.orchestration_id = $3::uuid
             AND job.id = attempt.job_id
             AND attempt.tenant_id = job.tenant_id
             AND attempt.workspace_id = job.workspace_id
             AND attempt.status = 'leased'`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        const cancelledJobs = await client.query(
          `UPDATE app.local_worker_jobs
           SET status = 'cancelled',
               lease_worker_id = NULL,
               lease_expires_at = NULL,
               completed_at = now(),
               error_code = 'orchestration_cancelled'
           WHERE tenant_id = $1::uuid
             AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid
             AND status IN ('queued', 'leased')`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        const cancelled = await client.query(
          `UPDATE app.agent_tasks
           SET status = 'cancelled',
               error_code = 'cancelled_by_user',
               lease_owner = NULL,
               lease_token = NULL,
               lease_expires_at = NULL,
               completed_at = now(),
               updated_at = now()
           WHERE tenant_id = $1::uuid
             AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid
             AND status IN ('queued', 'ready', 'running', 'waiting-for-approval')`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        const updated = await client.query(
          `UPDATE app.agent_orchestrations
           SET status = 'cancelled',
               completed_at = COALESCE(completed_at, now()),
               updated_at = now()
           WHERE tenant_id = $1::uuid
             AND workspace_id = $2::uuid
             AND id = $3::uuid
             AND status IN ('queued', 'running', 'waiting_for_approval')`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        if (updated.rowCount !== 1) {
          const latest = await client.query(
            `SELECT status FROM app.agent_orchestrations
             WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid`,
            [input.tenantId, input.workspaceId, input.orchestrationId],
          );
          const latestStatus = (latest.rows[0] as { status?: unknown } | undefined)?.status;
          return typeof latestStatus === "string"
            ? { kind: "already-terminal", status: latestStatus }
            : { kind: "not-found" };
        }
        return { kind: "cancelled", cancelledTaskCount: cancelled.rowCount ?? 0 };
      });
    },

    async listProjectRuns(input): Promise<ProjectRunSummary[]> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 20) {
        throw new Error("Project-run list limit must be an integer between 1 and 20.");
      }
      return withTransaction(async (client) => {
        const access = await findWorkspaceAccess(
          client, input.tenantId, input.workspaceId, input.userSubject,
        );
        if (!access || access.status !== "active") {
          throw new Error("An active workspace membership is required to read project runs.");
        }
        const result = await client.query(
          `SELECT
             orchestration.id::text AS id,
             orchestration.tenant_id::text AS "tenantId",
             orchestration.workspace_id::text AS "workspaceId",
             orchestration.project_name AS "projectName",
             orchestration.objective,
             orchestration.status,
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
             AND orchestration.project_name IS NOT NULL
           ORDER BY orchestration.updated_at DESC, orchestration.id ASC
           LIMIT $3
           FOR SHARE OF orchestration`,
          [input.tenantId, input.workspaceId, input.limit],
        );
        return result.rows.map((value) => {
          const row = value as Record<string, unknown>;
          if (
            typeof row.id !== "string" || !isValidTenantId(row.id) ||
            row.tenantId !== input.tenantId ||
            row.workspaceId !== input.workspaceId ||
            typeof row.projectName !== "string" ||
            typeof row.objective !== "string" ||
            typeof row.status !== "string" ||
            typeof row.createdAt !== "string" ||
            typeof row.updatedAt !== "string" ||
            !row.taskCounts || typeof row.taskCounts !== "object" ||
            Array.isArray(row.taskCounts)
          ) {
            throw new Error("Project-run listing returned an invalid durable record.");
          }
          const taskCounts: Record<string, number> = {};
          for (const [status, count] of Object.entries(row.taskCounts as Record<string, unknown>)) {
            if (!Number.isInteger(count) || (count as number) < 0) {
              throw new Error("Project-run task counts are invalid.");
            }
            taskCounts[status] = count as number;
          }
          return {
            id: row.id,
            projectName: row.projectName,
            objective: row.objective,
            status: row.status,
            taskCounts,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            startedAt: typeof row.startedAt === "string" ? row.startedAt : null,
            completedAt: typeof row.completedAt === "string" ? row.completedAt : null,
          };
        });
      });
    },

    async getProjectRun(input): Promise<ProjectRunRecord | null> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (!isValidTenantId(input.orchestrationId)) {
        throw new Error("Orchestration ID must be a UUID.");
      }
      return withTransaction(async (client) => {
        const access = await findWorkspaceAccess(
          client, input.tenantId, input.workspaceId, input.userSubject,
        );
        if (!access || access.status !== "active") {
          throw new Error("An active workspace membership is required to read project runs.");
        }
        const result = await client.query(
          `SELECT
             orchestration.id::text AS id,
             orchestration.tenant_id::text AS "tenantId",
             orchestration.workspace_id::text AS "workspaceId",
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
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        const row = result.rows[0] as Record<string, unknown> | undefined;
        if (!row) return null;
        if (
          row.id !== input.orchestrationId ||
          row.tenantId !== input.tenantId ||
          row.workspaceId !== input.workspaceId ||
          typeof row.projectName !== "string" ||
          typeof row.objective !== "string" ||
          !row.brief || typeof row.brief !== "object" || Array.isArray(row.brief) ||
          !row.planSnapshot || typeof row.planSnapshot !== "object" || Array.isArray(row.planSnapshot) ||
          !Array.isArray(row.acceptanceCriteria) ||
          typeof row.requestKey !== "string" ||
          typeof row.planVersion !== "string" ||
          typeof row.status !== "string" ||
          !Number.isInteger(row.maxConcurrency) || (row.maxConcurrency as number) < 1 ||
          (row.maxConcurrency as number) > 32 ||
          row.acceptanceCriteria.some((criterion) => typeof criterion !== "string") ||
          !row.taskCounts || typeof row.taskCounts !== "object" || Array.isArray(row.taskCounts) ||
          typeof row.createdAt !== "string" || typeof row.updatedAt !== "string"
        ) {
          throw new Error("Project-run retrieval returned an invalid durable record.");
        }
        const taskCounts: Record<string, number> = {};
        for (const [status, count] of Object.entries(row.taskCounts as Record<string, unknown>)) {
          if (!Number.isInteger(count) || (count as number) < 0) {
            throw new Error("Project-run task counts are invalid.");
          }
          taskCounts[status] = count as number;
        }
        return {
          id: row.id,
          tenantId: row.tenantId,
          workspaceId: row.workspaceId,
          projectName: row.projectName,
          objective: row.objective,
          brief: row.brief as Record<string, unknown>,
          planSnapshot: row.planSnapshot as Record<string, unknown>,
          acceptanceCriteria: row.acceptanceCriteria as string[],
          requestKey: row.requestKey,
          sourceRevision: typeof row.sourceRevision === "string" ? row.sourceRevision : null,
          planVersion: row.planVersion,
          status: row.status,
          maxConcurrency: Number(row.maxConcurrency),
          taskCounts,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          startedAt: typeof row.startedAt === "string" ? row.startedAt : null,
          completedAt: typeof row.completedAt === "string" ? row.completedAt : null,
        };
      });
    },

    async create(input): Promise<CreateOrchestrationResult> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (!isValidTenantId(input.id)) throw new Error("Orchestration ID must be a UUID.");
      if (
        !Number.isInteger(input.maxConcurrency) ||
        input.maxConcurrency < 1 ||
        input.maxConcurrency > 32 ||
        !input.planVersion.trim() ||
        input.planVersion.length > 100 ||
        input.tasks.length < 1 ||
        input.tasks.length > 200
      ) {
        throw new Error("Orchestration configuration is outside supported bounds.");
      }
      if (input.requireStableWorkspace === true &&
          (typeof input.expectedRepository !== "string" ||
            input.expectedRepository.trim().length === 0 || input.expectedRepository.length > 300)) {
        throw new Error("Stable-workspace orchestration requires an expected repository.");
      }
      if (input.expectedRepository !== undefined &&
          (typeof input.expectedRepository !== "string" || input.expectedRepository.trim().length === 0 || input.expectedRepository.length > 300)) {
        throw new Error("Expected repository is invalid.");
      }
      if (input.projectRun) {
        const run = input.projectRun;
        const briefBytes = new TextEncoder().encode(JSON.stringify(run.brief)).byteLength;
        const planBytes = new TextEncoder().encode(JSON.stringify(run.planSnapshot)).byteLength;
        const criteriaBytes = new TextEncoder().encode(JSON.stringify(run.acceptanceCriteria)).byteLength;
        if (
          typeof run.projectName !== "string" || !run.projectName.trim() || run.projectName.length > 160 ||
          typeof run.objective !== "string" || !run.objective.trim() || run.objective.length > 4000 ||
          !run.brief || typeof run.brief !== "object" || Array.isArray(run.brief) || briefBytes > 32_768 ||
          !run.planSnapshot || typeof run.planSnapshot !== "object" || Array.isArray(run.planSnapshot) || planBytes > 65_536 ||
          !Array.isArray(run.acceptanceCriteria) || run.acceptanceCriteria.length < 1 ||
          run.acceptanceCriteria.length > 200 || criteriaBytes > 16_384 ||
          run.acceptanceCriteria.some((item) => typeof item !== "string" || !item.trim() || item.length > 1000) ||
          typeof run.idempotencyKey !== "string" || !run.idempotencyKey.trim() || run.idempotencyKey.length > 200 ||
          (run.sourceRevision !== undefined && run.sourceRevision !== null &&
            (typeof run.sourceRevision !== "string" || !run.sourceRevision.trim() || run.sourceRevision.length > 200))
        ) {
          throw new Error("Project-run metadata is invalid or exceeds its durable storage bounds.");
        }
      }
      const graph: TaskGraph = { tasks: input.tasks };
      const graphErrors = validateTaskGraph(graph);
      if (graphErrors.length > 0) {
        throw new Error(`Invalid orchestration task graph: ${graphErrors.join(", ")}`);
      }
      const idempotencyKeys = new Set<string>();
      for (const task of input.tasks) {
        if (
          !isValidTenantId(task.id) ||
          idempotencyKeys.has(task.idempotencyKey) ||
          !Array.isArray(task.acceptanceCriteria) ||
          task.acceptanceCriteria.some((criterion) => typeof criterion !== "string" || criterion.length > 1000) ||
          !Array.isArray(task.modelPolicy?.requiredCapabilities) ||
          task.modelPolicy.requiredCapabilities.length === 0 ||
          task.modelPolicy.requiredCapabilities.some((capability) =>
            !["text", "vision", "tools", "coding", "long-context"].includes(capability)
          ) ||
          !["free-only", "paid-approved"].includes(task.modelPolicy.billingClass) ||
          !["public", "project-confidential", "sensitive"].includes(task.modelPolicy.privacyClass) ||
          (task.modelPolicy.maxLatencyMs !== undefined &&
            (!Number.isFinite(task.modelPolicy.maxLatencyMs) || task.modelPolicy.maxLatencyMs <= 0)) ||
          task.orchestrationId !== input.id ||
          task.tenantId !== input.tenantId ||
          task.projectId !== input.workspaceId ||
          task.status !== "queued" ||
          task.attemptCount !== 0 ||
          task.acceptanceCriteria.length > 50 ||
          new TextEncoder().encode(JSON.stringify(task.acceptanceCriteria)).byteLength > 10_000 ||
          task.objective.length > 12000 ||
          task.idempotencyKey.length > 200
        ) {
          throw new Error("Orchestration task is invalid or outside the authorized workspace.");
        }
        idempotencyKeys.add(task.idempotencyKey);
      }

      const requestFingerprint = input.projectRun ? createProjectRunFingerprint(input) : null;
      return withTransaction(async (client) => {
        await requireWorkspaceWriteAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        if (input.projectRun && requestFingerprint) {
          const existing = await client.query(
            `SELECT id::text AS id, request_fingerprint AS "requestFingerprint", status
             FROM app.agent_orchestrations
             WHERE tenant_id = $1::uuid
               AND workspace_id = $2::uuid
               AND request_key = $3
             FOR SHARE`,
            [input.tenantId, input.workspaceId, input.projectRun.idempotencyKey],
          );
          const row = existing.rows[0] as { id?: unknown; requestFingerprint?: unknown; status?: unknown } | undefined;
          if (typeof row?.id === "string") {
            if (row.requestFingerprint !== requestFingerprint) {
              throw new Error(row.requestFingerprint == null
                ? "This request key belongs to a legacy project run without a fingerprint; safe replay cannot be verified."
                : "This project-run idempotency key was already used for a different plan.");
            }
            if (typeof row.status !== "string") {
              throw new Error("Existing project-run status is invalid.");
            }
            return { orchestrationId: row.id, created: false, status: row.status };
          }
        }
        if (input.requireStableWorkspace === true) {
          // This row lock and the inserts share one transaction. Workspace
          // operation acquisition cannot race between the stability check and
          // queue creation.
          const workspace = await getWorkspaceDatabaseRevisionState(
            client, input.tenantId, input.workspaceId, input.userSubject,
          );
          if (!workspace.stable || workspace.leaseValid !== null) {
            throw new Error("The selected workspace has an active or unresolved operation.");
          }
          if (workspace.repository !== input.expectedRepository) {
            throw new Error("The plan repository must match the selected workspace repository.");
          }
        }
        const orchestrationInsert = await client.query(
          `INSERT INTO app.agent_orchestrations (
             id, tenant_id, workspace_id, requested_by_subject,
             status, max_concurrency, plan_version,
             project_name, objective, project_brief, plan_snapshot,
             acceptance_criteria, request_key, source_revision, request_fingerprint
           ) VALUES (
             $1::uuid, $2::uuid, $3::uuid, $4, 'queued', $5, $6,
             $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12, $13, $14
           )
           ON CONFLICT (tenant_id, workspace_id, request_key)
             WHERE request_key IS NOT NULL
           DO NOTHING
           RETURNING id::text AS id`,
          [
            input.id, input.tenantId, input.workspaceId, input.userSubject,
            input.maxConcurrency, input.planVersion,
            input.projectRun?.projectName ?? null,
            input.projectRun?.objective ?? null,
            input.projectRun ? JSON.stringify(input.projectRun.brief) : null,
            input.projectRun ? JSON.stringify(input.projectRun.planSnapshot) : null,
            input.projectRun ? JSON.stringify(input.projectRun.acceptanceCriteria) : null,
            input.projectRun?.idempotencyKey ?? null,
            input.projectRun?.sourceRevision ?? null,
            requestFingerprint,
          ],
        );
        const returnedId = (orchestrationInsert.rows[0] as { id?: unknown } | undefined)?.id;
        const insertedId = typeof returnedId === "string"
          ? returnedId
          : orchestrationInsert.rowCount === 1
            ? input.id
            : undefined;
        if (typeof insertedId !== "string") {
          if (!input.projectRun || !requestFingerprint) {
            throw new Error("Orchestration insert did not return its identifier.");
          }
          const existing = await client.query(
            `SELECT id::text AS id, request_fingerprint AS "requestFingerprint", status
             FROM app.agent_orchestrations
             WHERE tenant_id = $1::uuid
               AND workspace_id = $2::uuid
               AND request_key = $3
             FOR SHARE`,
            [input.tenantId, input.workspaceId, input.projectRun.idempotencyKey],
          );
          const row = existing.rows[0] as { id?: unknown; requestFingerprint?: unknown; status?: unknown } | undefined;
          if (typeof row?.id !== "string") {
            throw new Error("Idempotency conflict could not be resolved to an existing project run.");
          }
          if (row.requestFingerprint !== requestFingerprint) {
            throw new Error(row.requestFingerprint == null
                ? "This request key belongs to a legacy project run without a fingerprint; safe replay cannot be verified."
                : "This project-run idempotency key was already used for a different plan.");
          }
          if (typeof row.status !== "string") {
            throw new Error("Existing project-run status is invalid.");
          }
          return { orchestrationId: row.id, created: false, status: row.status };
        }
        for (const task of input.tasks) {
          await client.query(
            `INSERT INTO app.agent_tasks (
               id, tenant_id, workspace_id, orchestration_id, role, objective,
               acceptance_criteria, status, attempt_count, max_attempts,
               retryable, idempotency_key, model_policy, assigned_provider, assigned_model, execution_target
             ) VALUES (
               $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6,
               $7::jsonb, 'queued', 0, $8, $9, $10, $11::jsonb, $12, $13, $14
             )`,
            [
              task.id, input.tenantId, input.workspaceId, input.id, task.role,
              task.objective, JSON.stringify(task.acceptanceCriteria), task.maxAttempts,
              task.retryable, task.idempotencyKey, JSON.stringify(task.modelPolicy),
              task.assignedModel?.provider ?? null, task.assignedModel?.model ?? null,
              task.executionTarget ?? "provider",
            ],
          );
        }
        for (const task of input.tasks) {
          for (const dependencyId of task.dependencies) {
            await client.query(
              `INSERT INTO app.agent_task_dependencies (
                 tenant_id, workspace_id, orchestration_id, task_id, depends_on_task_id
               ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid)`,
              [input.tenantId, input.workspaceId, input.id, task.id, dependencyId],
            );
          }
        }
        return { orchestrationId: insertedId, created: true, status: "queued" };
      });
    },

    async claimReadyTasks(input): Promise<OrchestrationTask[]> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (!isValidTenantId(input.orchestrationId)) throw new Error("Orchestration ID must be a UUID.");
      if (typeof input.workerId !== "string" || input.workerId.trim().length < 1 || input.workerId.length > 200 ||
          /[\u0000-\u001f\u007f]/.test(input.workerId)) {
        throw new Error("Task claims require a valid worker ID.");
      }
      const limit = input.limit ?? 2;
      const leaseDurationMs = input.leaseDurationMs ?? 60_000;
      if (!Number.isInteger(limit) || limit < 1 || limit > 32) {
        throw new RangeError("Task claim limit must be between 1 and 32.");
      }
      if (!Number.isInteger(leaseDurationMs) || leaseDurationMs < 1_000 || leaseDurationMs > 900_000) {
        throw new RangeError("Task lease duration must be between 1000 and 900000 milliseconds.");
      }
      return withTransaction(async (client) => {
        await requireWorkspaceWriteAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        const orchestration = await client.query(
          `SELECT max_concurrency AS "maxConcurrency", status
           FROM app.agent_orchestrations
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
           FOR UPDATE`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        const config = orchestration.rows[0] as { maxConcurrency?: unknown; status?: unknown } | undefined;
        if (
          !config ||
          typeof config.maxConcurrency !== "number" ||
          !["queued", "running", "waiting_for_approval"].includes(String(config.status))
        ) {
          return [];
        }
        // Do not leave descendants queued forever when a prerequisite can no longer
        // succeed. Retryable failures remain pending until an explicit retry or exhaustion.
        await client.query(
          `WITH RECURSIVE blocked_tasks(id) AS (
             SELECT task.id
             FROM app.agent_tasks AS task
             WHERE task.tenant_id = $1::uuid
               AND task.workspace_id = $2::uuid
               AND task.orchestration_id = $3::uuid
               AND task.status = 'queued'
               AND EXISTS (
                 SELECT 1
                 FROM app.agent_task_dependencies AS dependency
                 INNER JOIN app.agent_tasks AS prerequisite
                   ON prerequisite.tenant_id = dependency.tenant_id
                  AND prerequisite.workspace_id = dependency.workspace_id
                  AND prerequisite.orchestration_id = dependency.orchestration_id
                  AND prerequisite.id = dependency.depends_on_task_id
                 WHERE dependency.tenant_id = task.tenant_id
                   AND dependency.workspace_id = task.workspace_id
                   AND dependency.orchestration_id = task.orchestration_id
                   AND dependency.task_id = task.id
                   AND (
                     prerequisite.status IN ('blocked', 'cancelled')
                     OR (
                       prerequisite.status IN ('failed', 'timed-out')
                       AND (
                         prerequisite.retryable = false
                         OR prerequisite.attempt_count >= prerequisite.max_attempts
                       )
                     )
                   )
               )
             UNION
             SELECT dependent.id
             FROM app.agent_tasks AS dependent
             INNER JOIN app.agent_task_dependencies AS dependency
               ON dependency.tenant_id = dependent.tenant_id
              AND dependency.workspace_id = dependent.workspace_id
              AND dependency.orchestration_id = dependent.orchestration_id
              AND dependency.task_id = dependent.id
             INNER JOIN blocked_tasks AS prerequisite
               ON prerequisite.id = dependency.depends_on_task_id
             WHERE dependent.tenant_id = $1::uuid
               AND dependent.workspace_id = $2::uuid
               AND dependent.orchestration_id = $3::uuid
               AND dependent.status = 'queued'
           )
           UPDATE app.agent_tasks AS task
           SET status = 'blocked',
               error_code = 'dependency_failed',
               completed_at = now(),
               updated_at = now()
           FROM blocked_tasks
           WHERE task.tenant_id = $1::uuid
             AND task.workspace_id = $2::uuid
             AND task.orchestration_id = $3::uuid
             AND task.id = blocked_tasks.id
             AND task.status = 'queued'`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );

        const running = await client.query(
          `SELECT count(*)::integer AS count FROM app.agent_tasks
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid AND status IN ('running', 'ready')`,
          [input.tenantId, input.workspaceId, input.orchestrationId],
        );
        const activeCount = Number((running.rows[0] as { count?: unknown } | undefined)?.count ?? 0);
        const available = Math.min(limit, Math.max(0, config.maxConcurrency - activeCount));
        if (available < 1) return [];

        const madeReady = await client.query(
          `WITH candidates AS (
             SELECT task.id
             FROM app.agent_tasks AS task
             WHERE task.tenant_id = $1::uuid
               AND task.workspace_id = $2::uuid
               AND task.orchestration_id = $3::uuid
               AND task.status = 'queued'
               AND task.execution_target = 'provider'
               AND task.attempt_count < task.max_attempts
               AND NOT EXISTS (
                 SELECT 1
                 FROM app.agent_task_dependencies AS dependency
                 INNER JOIN app.agent_tasks AS prerequisite
                   ON prerequisite.tenant_id = dependency.tenant_id
                  AND prerequisite.workspace_id = dependency.workspace_id
                  AND prerequisite.orchestration_id = dependency.orchestration_id
                  AND prerequisite.id = dependency.depends_on_task_id
                 WHERE dependency.tenant_id = task.tenant_id
                   AND dependency.workspace_id = task.workspace_id
                   AND dependency.orchestration_id = task.orchestration_id
                   AND dependency.task_id = task.id
                   AND prerequisite.status <> 'succeeded'
               )
             ORDER BY task.created_at ASC, task.id ASC
             LIMIT $4
             FOR UPDATE OF task SKIP LOCKED
           )
           UPDATE app.agent_tasks AS task
           SET status = 'ready', updated_at = now()
           FROM candidates
           WHERE task.id = candidates.id
             AND task.tenant_id = $1::uuid
             AND task.workspace_id = $2::uuid
             AND task.orchestration_id = $3::uuid
           RETURNING task.id::text AS id`,
          [input.tenantId, input.workspaceId, input.orchestrationId, available],
        );
        const readyIds = madeReady.rows
          .map((row) => (row as { id?: unknown }).id)
          .filter((id): id is string => typeof id === "string");
        if (readyIds.length === 0) {
          await refreshOrchestrationStatus(client, input.tenantId, input.workspaceId, input.orchestrationId);
          return [];
        }
        const started = await client.query(
          `UPDATE app.agent_tasks
           SET status = 'running',
               attempt_count = attempt_count + 1,
               started_at = COALESCE(started_at, now()),
               lease_owner = $5,
               lease_token = gen_random_uuid(),
               lease_expires_at = now() + ($6::integer * interval '1 millisecond'),
               updated_at = now()
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid
             AND id = ANY($4::uuid[])
             AND status = 'ready'
             AND attempt_count < max_attempts
           RETURNING id::text AS id`,
          [input.tenantId, input.workspaceId, input.orchestrationId, readyIds, input.workerId, leaseDurationMs],
        );
        const startedIds = started.rows
          .map((row) => (row as { id?: unknown }).id)
          .filter((id): id is string => typeof id === "string");
        if (startedIds.length === 0) {
          await refreshOrchestrationStatus(client, input.tenantId, input.workspaceId, input.orchestrationId);
          return [];
        }
        const claimed = await client.query(
          `${TASK_SELECT}
           WHERE task.tenant_id = $1::uuid AND task.workspace_id = $2::uuid
             AND task.orchestration_id = $3::uuid
             AND task.id = ANY($4::uuid[])
           ORDER BY task.created_at ASC, task.id ASC`,
          [input.tenantId, input.workspaceId, input.orchestrationId, startedIds],
        );
        await refreshOrchestrationStatus(client, input.tenantId, input.workspaceId, input.orchestrationId);
        return claimed.rows.map((row) => mapTask(row as TaskRow));
      });
    },

    async renewTaskLease(input): Promise<string | null> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (!isValidTenantId(input.orchestrationId) || !isValidTenantId(input.taskId)) {
        throw new Error("Task and orchestration IDs must be UUIDs.");
      }
      if (typeof input.workerId !== "string" || input.workerId.trim().length < 1 ||
          input.workerId.length > 200 || /[\u0000-\u001f\u007f]/.test(input.workerId)) {
        throw new Error("Task lease renewal requires a valid worker ID.");
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.leaseToken)) {
        throw new Error("Task lease renewal requires a valid lease token.");
      }
      const leaseDurationMs = input.leaseDurationMs ?? 60_000;
      if (!Number.isInteger(leaseDurationMs) || leaseDurationMs < 1_000 || leaseDurationMs > 900_000) {
        throw new RangeError("Task lease duration must be between 1000 and 900000 milliseconds.");
      }
      return withTransaction(async (client) => {
        await requireWorkspaceWriteAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        const renewed = await client.query(
          `UPDATE app.agent_tasks
           SET lease_expires_at = now() + ($7::integer * interval '1 millisecond'),
               updated_at = now()
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid AND id = $4::uuid
             AND status = 'running'
             AND lease_owner = $5
             AND lease_token = $6::uuid
             AND lease_expires_at > now()
           RETURNING lease_expires_at::text AS "leaseExpiresAt"`,
          [
            input.tenantId, input.workspaceId, input.orchestrationId, input.taskId,
            input.workerId, input.leaseToken, leaseDurationMs,
          ],
        );
        const expiresAt = (renewed.rows[0] as { leaseExpiresAt?: unknown } | undefined)?.leaseExpiresAt;
        return typeof expiresAt === "string" ? expiresAt : null;
      });
    },

    async transitionTask(input): Promise<OrchestrationTask | null> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (!isValidTenantId(input.orchestrationId) || !isValidTenantId(input.taskId)) {
        throw new Error("Task and orchestration IDs must be UUIDs.");
      }
      if (input.expectedStatus === "running" &&
          (typeof input.leaseToken !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.leaseToken))) {
        throw new Error("Running task transitions require the current lease token.");
      }
      if (input.nextStatus === "running" || input.nextStatus === "ready") return null;
      return withTransaction(async (client) => {
        await requireWorkspaceWriteAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        if (!(await lockOrchestrationForMutation(
          client, input.tenantId, input.workspaceId, input.orchestrationId,
        ))) return null;
        const selected = await client.query(
          `${TASK_SELECT}
           WHERE task.tenant_id = $1::uuid AND task.workspace_id = $2::uuid
             AND task.orchestration_id = $3::uuid AND task.id = $4::uuid
           FOR UPDATE OF task`,
          [input.tenantId, input.workspaceId, input.orchestrationId, input.taskId],
        );
        const row = selected.rows[0] as TaskRow | undefined;
        if (!row) return null;
        const current = mapTask(row);
        if (current.status !== input.expectedStatus) return null;
        const transitioned = transitionTask(current, input.nextStatus);
        if (!transitioned) return null;
        const updated = { ...transitioned };
        delete updated.lease;
        if (input.errorCode !== undefined && input.errorCode.length > 100) {
          throw new RangeError("Task error code cannot exceed 100 characters.");
        }
        const completed = TERMINAL_TASK_STATUSES.has(updated.status);
        const changed = await client.query(
          `UPDATE app.agent_tasks
           SET status = $5,
               attempt_count = $6,
               error_code = $7,
               lease_owner = NULL,
               lease_token = NULL,
               lease_expires_at = NULL,
               started_at = CASE WHEN $5 = 'running' THEN now() ELSE started_at END,
               completed_at = CASE WHEN $8 THEN now() ELSE NULL END,
               updated_at = now()
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid AND id = $4::uuid
             AND status = $9
             AND ($10::uuid IS NULL OR lease_token = $10::uuid)
             AND (status <> 'running' OR lease_expires_at > now())
           RETURNING id`,
          [
            input.tenantId, input.workspaceId, input.orchestrationId, input.taskId,
            updated.status, updated.attemptCount, input.errorCode ?? null, completed, current.status,
            input.leaseToken ?? null,
          ],
        );
        if (changed.rowCount !== 1) return null;
        await refreshOrchestrationStatus(client, input.tenantId, input.workspaceId, input.orchestrationId);
        return updated;
      });
    },

    async retryTask(input): Promise<OrchestrationTask | null> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (!isValidTenantId(input.orchestrationId) || !isValidTenantId(input.taskId)) {
        throw new Error("Task and orchestration IDs must be UUIDs.");
      }
      return withTransaction(async (client) => {
        await requireWorkspaceWriteAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        if (!(await lockOrchestrationForMutation(
          client, input.tenantId, input.workspaceId, input.orchestrationId,
        ))) return null;
        const selected = await client.query(
          `${TASK_SELECT}
           WHERE task.tenant_id = $1::uuid AND task.workspace_id = $2::uuid
             AND task.orchestration_id = $3::uuid AND task.id = $4::uuid
           FOR UPDATE OF task`,
          [input.tenantId, input.workspaceId, input.orchestrationId, input.taskId],
        );
        const row = selected.rows[0] as TaskRow | undefined;
        if (!row) return null;
        const updated = retryTask(mapTask(row));
        if (!updated) return null;
        const changed = await client.query(
          `UPDATE app.agent_tasks
           SET status = 'queued', completed_at = NULL, error_code = NULL,
               lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL, updated_at = now()
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND orchestration_id = $3::uuid AND id = $4::uuid
             AND status IN ('failed', 'timed-out')`,
          [input.tenantId, input.workspaceId, input.orchestrationId, input.taskId],
        );
        if (changed.rowCount !== 1) return null;
        await refreshOrchestrationStatus(client, input.tenantId, input.workspaceId, input.orchestrationId);
        return updated;
      });
    },

    async recoverExpiredTaskLeases(input): Promise<string[]> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (!isValidTenantId(input.orchestrationId)) throw new Error("Orchestration ID must be a UUID.");
      const limit = input.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        throw new RangeError("Lease recovery limit must be between 1 and 500.");
      }
      return withTransaction(async (client) => {
        await requireWorkspaceWriteAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        if (!(await lockOrchestrationForMutation(
          client, input.tenantId, input.workspaceId, input.orchestrationId,
        ))) return [];
        const recovered = await client.query(
          `WITH expired AS (
             SELECT id
             FROM app.agent_tasks
             WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
               AND orchestration_id = $3::uuid
               AND status = 'running' AND lease_expires_at <= now()
             ORDER BY lease_expires_at ASC, id ASC
             LIMIT $4
             FOR UPDATE SKIP LOCKED
           )
           UPDATE app.agent_tasks AS task
           SET status = 'timed-out',
               error_code = 'lease_expired',
               lease_owner = NULL,
               lease_token = NULL,
               lease_expires_at = NULL,
               completed_at = now(),
               updated_at = now()
           FROM expired
           WHERE task.tenant_id = $1::uuid AND task.workspace_id = $2::uuid
             AND task.orchestration_id = $3::uuid AND task.id = expired.id
           RETURNING task.id::text AS id`,
          [input.tenantId, input.workspaceId, input.orchestrationId, limit],
        );
        const ids = recovered.rows
          .map((row) => (row as { id?: unknown }).id)
          .filter((id): id is string => typeof id === "string");
        await refreshOrchestrationStatus(client, input.tenantId, input.workspaceId, input.orchestrationId);
        return ids;
      });
    },
  };
}