import { enqueueLocalWorkerJob, type EnqueueLocalWorkerJobResult } from "../db/local-worker-jobs.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import { isValidTenantId } from "../db/tenant-memberships.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type LocalWorkerTaskDispatchResult =
  | { kind: "queued"; taskId: string; orchestrationId: string; jobId: string; jobStatus: string; existing: boolean }
  | { kind: "capacity-full"; taskId: string; orchestrationId: string }
  | { kind: "not-runnable"; reason: "orchestration-inactive" | "workspace-inactive" | "wrong-lane" | "task-terminal" | "dependencies-incomplete" };

/**
 * Atomically reserves an orchestration concurrency slot and queues its
 * task-specific local-worker job. The caller MUST provide a transaction-scoped
 * client; this function never opens or commits a transaction itself.
 *
 * Lock order: orchestration -> workspace -> task -> snapshot/grant -> job.
 * The generic provider scheduler also locks orchestration before task rows,
 * and excludes local_worker tasks from its candidate set.
 *
 * The task remains ready after dispatch. The paired worker claim path must
 * subsequently bind its worker-job lease to a task lease in the same database
 * transaction before execution is considered operationally complete.
 */
export async function dispatchLocalWorkerOrchestrationTask(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    taskId: string;
    snapshotId: string;
    executionGrantId: string;
    actorSubject: string;
    maxAttempts?: number;
    maxRuntimeMs?: number;
    priority?: number;
  },
): Promise<LocalWorkerTaskDispatchResult> {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    !UUID.test(input.taskId) ||
    !UUID.test(input.snapshotId) ||
    !UUID.test(input.executionGrantId) ||
    typeof input.actorSubject !== "string" ||
    input.actorSubject.length < 1 ||
    input.actorSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.actorSubject)
  ) {
    throw new Error("Local-worker orchestration dispatch identity is invalid.");
  }

  const taskIdentity = await client.query(
    `SELECT orchestration_id::text AS "orchestrationId"
     FROM app.agent_tasks
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid`,
    [input.tenantId, input.workspaceId, input.taskId],
  );
  const discovered = taskIdentity.rows[0] as { orchestrationId?: unknown } | undefined;
  if (typeof discovered?.orchestrationId !== "string" || !UUID.test(discovered.orchestrationId)) {
    return { kind: "not-runnable", reason: "task-terminal" };
  }
  const orchestrationId = discovered.orchestrationId;

  const orchestrationResult = await client.query(
    `SELECT status, max_concurrency AS "maxConcurrency"
     FROM app.agent_orchestrations
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, orchestrationId],
  );
  const orchestration = orchestrationResult.rows[0] as {
    status?: unknown;
    maxConcurrency?: unknown;
  } | undefined;
  if (
    !orchestration ||
    (orchestration.status !== "queued" && orchestration.status !== "running") ||
    !Number.isSafeInteger(Number(orchestration.maxConcurrency)) ||
    Number(orchestration.maxConcurrency) < 1
  ) {
    return {
      kind: "not-runnable",
      reason: "orchestration-inactive",
    };
  }

  // Lock workspace before task. Suspension and deletion therefore serialize
  // ahead of any subsequent snapshot, grant, or queue mutation.
  const workspaceResult = await client.query(
    `SELECT status
     FROM app.workspaces
     WHERE tenant_id = $1::uuid AND id = $2::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId],
  );
  const workspace = workspaceResult.rows[0] as { status?: unknown } | undefined;
  if (workspace?.status !== "active") {
    return { kind: "not-runnable", reason: "workspace-inactive" };
  }

  const taskResult = await client.query(
    `SELECT task.id::text AS "taskId",
            task.status,
            task.execution_target AS "executionTarget",
            task.attempt_count AS "attemptCount",
            task.max_attempts AS "maxAttempts",
            NOT EXISTS (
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
            ) AS "dependenciesSucceeded"
     FROM app.agent_tasks AS task
     WHERE task.tenant_id = $1::uuid
       AND task.workspace_id = $2::uuid
       AND task.orchestration_id = $3::uuid
       AND task.id = $4::uuid
     FOR UPDATE OF task`,
    [input.tenantId, input.workspaceId, orchestrationId, input.taskId],
  );
  const task = taskResult.rows[0] as {
    taskId?: unknown;
    status?: unknown;
    executionTarget?: unknown;
    attemptCount?: unknown;
    maxAttempts?: unknown;
    dependenciesSucceeded?: unknown;
  } | undefined;
  if (!task || task.status === "succeeded" || task.status === "failed" ||
      task.status === "blocked" || task.status === "cancelled" || task.status === "timed-out") {
    return { kind: "not-runnable", reason: "task-terminal" };
  }
  if (task.executionTarget !== "local_worker") {
    return { kind: "not-runnable", reason: "wrong-lane" };
  }
  if (task.status !== "queued" && task.status !== "ready") {
    return { kind: "not-runnable", reason: "task-terminal" };
  }
  if (task.dependenciesSucceeded !== true) {
    return { kind: "not-runnable", reason: "dependencies-incomplete" };
  }
  const taskAttemptCount = Number(task.attemptCount);
  const taskMaxAttempts = Number(task.maxAttempts);
  if (
    !Number.isSafeInteger(taskAttemptCount) || taskAttemptCount < 0 ||
    !Number.isSafeInteger(taskMaxAttempts) || taskMaxAttempts < 1
  ) {
    throw new Error("Local-worker orchestration task attempt bounds are invalid.");
  }
  const remainingTaskAttempts = taskMaxAttempts - taskAttemptCount;
  if (remainingTaskAttempts < 1) {
    return { kind: "not-runnable", reason: "task-terminal" };
  }
  const jobMaxAttempts = input.maxAttempts ?? remainingTaskAttempts;
  if (!Number.isSafeInteger(jobMaxAttempts) || jobMaxAttempts < 1 || jobMaxAttempts > remainingTaskAttempts) {
    throw new Error("Local-worker job attempts cannot exceed the task's remaining attempt budget.");
  }

  const activeResult = await client.query(
    `SELECT count(*)::integer AS count
     FROM app.agent_tasks
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND orchestration_id = $3::uuid
       AND id <> $4::uuid
       AND status IN ('running', 'ready')`,
    [input.tenantId, input.workspaceId, orchestrationId, input.taskId],
  );
  const activeCountRow = activeResult.rows[0] as { count?: unknown } | undefined;
  const activeCount = Number(activeCountRow?.count ?? 0);
  const maxConcurrency = Number(orchestration.maxConcurrency);
  if (!Number.isSafeInteger(activeCount) || activeCount < 0) {
    throw new Error("Orchestration concurrency accounting returned an invalid count.");
  }
  if (activeCount >= maxConcurrency) {
    return { kind: "capacity-full", taskId: input.taskId, orchestrationId };
  }

  if (task.status === "queued") {
    // The task activity trigger attributes this transition to a user only
    // when the transaction also carries a verified signed workspace context.
    await client.query("SELECT set_config('app.orchestration_actor_kind', 'user', true)");
    const reserved = await client.query(
      `UPDATE app.agent_tasks
       SET status = 'ready', updated_at = now()
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid
         AND id = $4::uuid
         AND execution_target = 'local_worker'
         AND status = 'queued'
       RETURNING id`,
      [input.tenantId, input.workspaceId, orchestrationId, input.taskId],
    );
    if (reserved.rowCount !== 1) {
      throw new Error("The local-worker orchestration task could not reserve its concurrency slot.");
    }
  }

  // The task and workspace are already locked in the canonical order above.
  // enqueueLocalWorkerJob consumes the exact task/snapshot-bound grant and
  // inserts the durable job in this same caller-owned transaction.
  const queued: EnqueueLocalWorkerJobResult = await enqueueLocalWorkerJob(client, {
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    taskId: input.taskId,
    snapshotId: input.snapshotId,
    executionGrantId: input.executionGrantId,
    actorSubject: input.actorSubject,
    maxAttempts: jobMaxAttempts,
    maxRuntimeMs: input.maxRuntimeMs,
    priority: input.priority,
  });
  if (queued.kind !== "queued" && queued.status !== "queued" && queued.status !== "leased") {
    throw new Error("A terminal local-worker job cannot be attached to a nonterminal orchestration task.");
  }

  const orchestrationStarted = await client.query(
    `UPDATE app.agent_orchestrations
     SET status = 'running',
         started_at = COALESCE(started_at, now()),
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND status IN ('queued', 'running')
     RETURNING id`,
    [input.tenantId, input.workspaceId, orchestrationId],
  );
  if (orchestrationStarted.rowCount !== 1) {
    throw new Error("The orchestration could not record its local-worker dispatch transition.");
  }

  return {
    kind: "queued",
    taskId: input.taskId,
    orchestrationId,
    jobId: queued.jobId,
    jobStatus: queued.status,
    existing: queued.kind === "existing",
  };
}
