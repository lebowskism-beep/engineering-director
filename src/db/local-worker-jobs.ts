import { createHash, randomUUID } from "node:crypto";
import { LocalWorkerJobSchema, type LocalWorkerResult } from "../sandbox/local-worker-protocol.js";
import type { DatabaseTransactionClient } from "./transaction.js";
import { isValidTenantId } from "./tenant-memberships.js";
import { localWorkerExecutionTaskDigest } from "./local-worker-execution-grants.js";
import { refreshOrchestrationStatus } from "../orchestration/durable-orchestration-store.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INITIAL_LEASE_MS = 15_000;

const HEARTBEAT_INTERVAL_MS = 5_000;

interface LockedLocalWorkerJobContext {
  orchestration: Record<string, unknown>;
  workspace: Record<string, unknown>;
  task: Record<string, unknown>;
  snapshot: Record<string, unknown>;
  grant: Record<string, unknown>;
  worker: Record<string, unknown> | null;
  job: Record<string, unknown>;
}

/**
 * Locks a job's full parent chain in the shared order:
 * orchestration -> workspace -> task -> grant -> worker -> job.
 * The initial identity lookup is intentionally unlocked; every identity is
 * rechecked after its corresponding row lock is acquired.
 */
async function lockLocalWorkerJobContext(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; jobId: string; workerId?: string },
): Promise<LockedLocalWorkerJobContext | null> {
  const identityResult = await client.query(
    `SELECT orchestration_id::text AS "orchestrationId",
            task_id::text AS "taskId",
            snapshot_id::text AS "snapshotId",
            execution_grant_id::text AS "executionGrantId"
     FROM app.local_worker_jobs
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid`,
    [input.tenantId, input.workspaceId, input.jobId],
  );
  const identity = identityResult.rows[0] as Record<string, unknown> | undefined;
  if (
    typeof identity?.orchestrationId !== "string" ||
    !UUID_PATTERN.test(identity.orchestrationId) ||
    typeof identity.taskId !== "string" ||
    !UUID_PATTERN.test(identity.taskId) ||
    typeof identity.snapshotId !== "string" ||
    !UUID_PATTERN.test(identity.snapshotId) ||
    typeof identity.executionGrantId !== "string" ||
    !UUID_PATTERN.test(identity.executionGrantId)
  ) return null;

  const orchestrationResult = await client.query(
    `SELECT status, max_concurrency AS "maxConcurrency"
     FROM app.agent_orchestrations
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, identity.orchestrationId],
  );
  const orchestration = orchestrationResult.rows[0] as Record<string, unknown> | undefined;
  if (!orchestration) return null;

  const workspaceResult = await client.query(
    `SELECT status, revision
     FROM app.workspaces
     WHERE tenant_id = $1::uuid AND id = $2::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId],
  );
  const workspace = workspaceResult.rows[0] as Record<string, unknown> | undefined;
  if (!workspace) return null;

  const taskResult = await client.query(
    `SELECT task.id::text AS "taskId",
            task.orchestration_id::text AS "orchestrationId",
            task.status,
            task.execution_target AS "executionTarget",
            task.attempt_count AS "attemptCount",
            task.max_attempts AS "maxAttempts",
            task.lease_owner AS "leaseOwner",
            task.lease_token::text AS "leaseToken",
            task.lease_expires_at AS "leaseExpiresAt",
            (task.lease_expires_at <= now()) AS "taskLeaseExpired",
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
    [input.tenantId, input.workspaceId, identity.orchestrationId, identity.taskId],
  );
  const task = taskResult.rows[0] as Record<string, unknown> | undefined;
  if (!task) return null;

  const snapshotResult = await client.query(
    `SELECT snapshot.id::text AS "snapshotId",
            snapshot.status,
            snapshot.workspace_revision AS "workspaceRevision",
            snapshot.source_commit AS "repositoryCommit",
            snapshot.archive_sha256 AS "snapshotSha256",
            snapshot.byte_count AS "snapshotBytes",
            snapshot.file_count AS "snapshotFiles",
            workspace.revision AS "currentWorkspaceRevision"
     FROM app.workspace_snapshots AS snapshot
     INNER JOIN app.workspaces AS workspace
       ON workspace.tenant_id = snapshot.tenant_id
      AND workspace.id = snapshot.workspace_id
     WHERE snapshot.tenant_id = $1::uuid
       AND snapshot.workspace_id = $2::uuid
       AND snapshot.id = $3::uuid
     FOR SHARE OF snapshot`,
    [input.tenantId, input.workspaceId, identity.snapshotId],
  );
  const snapshot = snapshotResult.rows[0] as Record<string, unknown> | undefined;
  if (!snapshot) return null;

  const grantResult = await client.query(
    `SELECT id::text AS "grantId",
            orchestration_id::text AS "orchestrationId",
            task_id::text AS "taskId",
            snapshot_id::text AS "snapshotId",
            snapshot_sha256 AS "snapshotSha256",
            workspace_revision AS "workspaceRevision",
            capability,
            task_digest AS "taskDigest",
            granted_by_subject AS "grantedBySubject",
            consumed_at AS "consumedAt",
            revoked_at AS "revokedAt",
            expires_at AS "expiresAt",
            (expires_at > now()) AS "grantUnexpired"
     FROM app.local_worker_execution_grants
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, identity.executionGrantId],
  );
  const grant = grantResult.rows[0] as Record<string, unknown> | undefined;
  if (!grant) return null;

  let worker: Record<string, unknown> | null = null;
  if (input.workerId) {
    const workerResult = await client.query(
      `SELECT status, capabilities
       FROM app.local_workers
       WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
       FOR UPDATE`,
      [input.tenantId, input.workspaceId, input.workerId],
    );
    worker = workerResult.rows[0] as Record<string, unknown> | undefined ?? null;
    if (!worker) return null;
  }

  const jobResult = await client.query(
    `SELECT id::text AS "jobId",
            orchestration_id::text AS "orchestrationId",
            task_id::text AS "taskId",
            execution_grant_id::text AS "executionGrantId",
            execution_grant_actor_subject AS "executionGrantActorSubject",
            snapshot_id::text AS "snapshotId",
            snapshot_sha256 AS "snapshotSha256",
            workspace_revision AS "workspaceRevision",
            task_digest AS "taskDigest",
            capability,
            status,
            attempt_count AS "attemptCount",
            max_attempts AS "maxAttempts",
            max_runtime_ms AS "maxRuntimeMs",
            fencing_token::text AS "fencingToken",
            lease_worker_id::text AS "leaseWorkerId",
            lease_started_at AS "leaseStartedAt",
            lease_expires_at AS "leaseExpiresAt",
            task_lease_token::text AS "taskLeaseToken",
            task_attempt_number AS "taskAttemptNumber",
            available_at AS "availableAt",
            (available_at <= now()) AS "available",
            (lease_expires_at > now()) AS "leaseLive",
            EXISTS (
              SELECT 1 FROM app.agent_tasks AS task_fence
              WHERE task_fence.tenant_id = app.local_worker_jobs.tenant_id
                AND task_fence.workspace_id = app.local_worker_jobs.workspace_id
                AND task_fence.orchestration_id = app.local_worker_jobs.orchestration_id
                AND task_fence.id = app.local_worker_jobs.task_id
                AND task_fence.status = 'running'
                AND task_fence.lease_owner = app.local_worker_jobs.lease_worker_id::text
                AND task_fence.lease_token = app.local_worker_jobs.task_lease_token
                AND task_fence.attempt_count = app.local_worker_jobs.task_attempt_number
                AND task_fence.lease_expires_at = app.local_worker_jobs.lease_expires_at
            ) AS "taskLeaseMatches",
            repository_commit AS "repositoryCommit",
            snapshot_bytes AS "snapshotBytes",
            snapshot_files AS "snapshotFiles"
     FROM app.local_worker_jobs
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, input.jobId],
  );
  const job = jobResult.rows[0] as Record<string, unknown> | undefined;
  if (!job) return null;

  if (
    job.orchestrationId !== identity.orchestrationId ||
    job.taskId !== identity.taskId ||
    job.executionGrantId !== identity.executionGrantId ||
    task.orchestrationId !== identity.orchestrationId ||
    grant.orchestrationId !== identity.orchestrationId ||
    grant.taskId !== identity.taskId
  ) return null;

  return { orchestration, workspace, task, snapshot, grant, worker, job };
}

export interface ClaimedLocalWorkerJob {
  protocolVersion: 1;
  jobId: string;
  attemptId: string;
  workerId: string;
  tenantId: string;
  workspaceId: string;
  taskDigest: string;
  snapshotId: string;
  workspaceRevision: number;
  repositoryCommit: string | null;
  capability: "node_builtin_tests";
  snapshotSha256: string;
  snapshotBytes: number;
  snapshotFiles: number;
  fencingToken: string;
  issuedAt: number;
  leaseExpiresAt: number;
  heartbeatIntervalMs: number;
  maxRuntimeMs: number;
}

export type ClaimLocalWorkerJobResult =
  | { kind: "claimed"; job: ClaimedLocalWorkerJob }
  | { kind: "no-job" }
  | { kind: "worker-inactive" };

/**
 * Claims one queued job under the worker's paired-owner tenant context.
 * The worker row is locked before the queue row so pause/revoke and claim
 * serialize. SKIP LOCKED prevents two workers from claiming the same job.
 */
async function fenceQueuedLocalWorkerJob(
  client: DatabaseTransactionClient,
  context: LockedLocalWorkerJobContext,
  input: { tenantId: string; workspaceId: string },
  errorCode: string,
): Promise<void> {
  const { orchestration, task, job } = context;
  await client.query(
    `UPDATE app.local_worker_jobs
     SET status = 'cancelled',
         lease_worker_id = NULL,
         lease_expires_at = NULL,
         completed_at = now(),
         error_code = $4
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND status = 'queued'`,
    [input.tenantId, input.workspaceId, job.jobId, errorCode],
  );

  if (
    task.status === "running" &&
    task.executionTarget === "local_worker" &&
    typeof job.taskLeaseToken === "string" &&
    task.leaseToken === job.taskLeaseToken &&
    Number(task.attemptCount) === Number(job.taskAttemptNumber)
  ) {
    await client.query(
      `UPDATE app.agent_tasks
       SET status = 'timed-out',
           error_code = $5,
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           completed_at = now(),
           updated_at = now()
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid
         AND id = $4::uuid
         AND status = 'running'
         AND execution_target = 'local_worker'
         AND lease_token = $6::uuid
         AND attempt_count = $7
       RETURNING id`,
      [input.tenantId, input.workspaceId, job.orchestrationId, job.taskId, errorCode, job.taskLeaseToken, job.taskAttemptNumber],
    );
  } else if (task.status === "ready") {
    await client.query(
      `UPDATE app.agent_tasks
       SET status = CASE WHEN $5 LIKE '%attempt_limit%' THEN 'timed-out' ELSE 'queued' END,
           error_code = $5,
           completed_at = CASE WHEN $5 LIKE '%attempt_limit%' THEN now() ELSE NULL END,
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           updated_at = now()
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid
         AND id = $4::uuid
         AND status = 'ready'`,
      [input.tenantId, input.workspaceId, job.orchestrationId, job.taskId, errorCode],
    );
  }
  if (["queued", "running"].includes(String(orchestration.status))) {
    await refreshOrchestrationStatus(
      client,
      input.tenantId,
      input.workspaceId,
      String(orchestration.id ?? job.orchestrationId),
    );
  }
}

export async function claimLocalWorkerJob(
  client: DatabaseTransactionClient,
  input: { workerId: string; tenantId: string; workspaceId: string },
): Promise<ClaimLocalWorkerJobResult> {
  if (
    !UUID_PATTERN.test(input.workerId) ||
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId)
  ) {
    throw new Error("Worker claim identity is invalid.");
  }

  // Recovery only locks the worker-job/attempt rows and never reaches back to
  // orchestration or task rows. Run it before acquiring the parent lock chain.
  await recoverExpiredLocalWorkerJobs(client, {
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    limit: 25,
  });

  const candidateResult = await client.query(
    `SELECT id::text AS "jobId"
     FROM app.local_worker_jobs
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND status = 'queued'
       AND capability = 'node_builtin_tests'
       AND execution_grant_id IS NOT NULL
       AND available_at <= now()
       AND attempt_count < max_attempts
     ORDER BY priority DESC, available_at ASC, created_at ASC, id ASC
     LIMIT 1`,
    [input.tenantId, input.workspaceId],
  );
  const candidate = candidateResult.rows[0] as { jobId?: unknown } | undefined;
  if (typeof candidate?.jobId !== "string" || !UUID_PATTERN.test(candidate.jobId)) {
    const idleWorkspace = await client.query(
      `SELECT status FROM app.workspaces
       WHERE tenant_id = $1::uuid AND id = $2::uuid
       FOR UPDATE`,
      [input.tenantId, input.workspaceId],
    );
    const workspace = idleWorkspace.rows[0] as { status?: unknown } | undefined;
    const idleWorker = await client.query(
      `SELECT status, capabilities FROM app.local_workers
       WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
       FOR UPDATE`,
      [input.tenantId, input.workspaceId, input.workerId],
    );
    const worker = idleWorker.rows[0] as { status?: unknown; capabilities?: unknown } | undefined;
    if (
      workspace?.status !== "active" ||
      worker === undefined ||
      worker.status !== "active" ||
      !Array.isArray(worker.capabilities) ||
      !worker.capabilities.includes("node_builtin_tests")
    ) return { kind: "worker-inactive" };
    return { kind: "no-job" };
  }

  const context = await lockLocalWorkerJobContext(client, {
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    jobId: candidate.jobId,
    workerId: input.workerId,
  });
  if (!context) return { kind: "no-job" };

  const { orchestration, workspace, task, snapshot, grant, worker, job } = context;
  if (
    !["queued", "running"].includes(String(orchestration.status)) ||
    workspace.status !== "active"
  ) {
    await fenceQueuedLocalWorkerJob(client, context, input, "worker_parent_scope_inactive");
    return { kind: "no-job" };
  }
  if (
    worker === null ||
    worker.status !== "active" ||
    !Array.isArray(worker.capabilities) ||
    !worker.capabilities.includes("node_builtin_tests")
  ) return { kind: "worker-inactive" };
  if (job.status !== "queued") return { kind: "no-job" };
  if (
    job.capability !== "node_builtin_tests" ||
    job.available !== true
  ) {
    await fenceQueuedLocalWorkerJob(client, context, input, "worker_job_provenance_invalid");
    return { kind: "no-job" };
  }
  if (Number(job.attemptCount) >= Number(job.maxAttempts)) {
    await fenceQueuedLocalWorkerJob(client, context, input, "worker_job_attempt_limit");
    return { kind: "no-job" };
  }

  if (
    task.executionTarget !== "local_worker" ||
    task.dependenciesSucceeded !== true ||
    grant.consumedAt === null ||
    grant.consumedAt === undefined ||
    grant.revokedAt !== null ||
    grant.grantUnexpired !== true ||
    grant.grantId !== job.executionGrantId ||
    grant.snapshotId !== job.snapshotId ||
    grant.snapshotSha256 !== job.snapshotSha256 ||
    Number(grant.workspaceRevision) !== Number(job.workspaceRevision) ||
    grant.capability !== job.capability ||
    grant.taskDigest !== job.taskDigest ||
    grant.grantedBySubject !== job.executionGrantActorSubject ||
    snapshot.status !== "committed" ||
    snapshot.snapshotId !== job.snapshotId ||
    snapshot.snapshotSha256 !== job.snapshotSha256 ||
    Number(snapshot.workspaceRevision) !== Number(job.workspaceRevision) ||
    Number(snapshot.currentWorkspaceRevision) !== Number(job.workspaceRevision) ||
    Number(snapshot.snapshotBytes) !== Number(job.snapshotBytes) ||
    Number(snapshot.snapshotFiles) !== Number(job.snapshotFiles) ||
    snapshot.repositoryCommit !== job.repositoryCommit ||
    Number(workspace.revision) !== Number(job.workspaceRevision)
  ) {
    await fenceQueuedLocalWorkerJob(client, context, input, "worker_job_provenance_invalid");
    return { kind: "no-job" };
  }

  const taskAttemptCount = Number(task.attemptCount);
  const taskMaxAttempts = Number(task.maxAttempts);
  if (
    !Number.isSafeInteger(taskAttemptCount) || taskAttemptCount < 0 ||
    !Number.isSafeInteger(taskMaxAttempts) || taskMaxAttempts < 1 ||
    taskAttemptCount >= taskMaxAttempts
  ) {
    await fenceQueuedLocalWorkerJob(client, context, input, "orchestration_task_attempt_limit");
    return { kind: "no-job" };
  }

  if (task.status === "running") {
    if (
      task.taskLeaseExpired !== true ||
      typeof task.leaseToken !== "string" ||
      task.leaseToken !== job.taskLeaseToken ||
      Number(job.taskAttemptNumber) !== taskAttemptCount
    ) {
      await fenceQueuedLocalWorkerJob(client, context, input, "orchestration_task_lease_fence_stale");
      return { kind: "no-job" };
    }

    const reset = await client.query(
      `UPDATE app.agent_tasks
       SET status = 'ready',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           error_code = 'worker_lease_expired',
           updated_at = now()
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid
         AND id = $4::uuid
         AND status = 'running'
         AND lease_token = $5::uuid
         AND lease_expires_at <= now()
       RETURNING id`,
      [input.tenantId, input.workspaceId, job.orchestrationId, job.taskId, task.leaseToken],
    );
    if (reset.rowCount !== 1) {
      await fenceQueuedLocalWorkerJob(client, context, input, "orchestration_task_lease_recovery_failed");
      return { kind: "no-job" };
    }
  } else if (task.status === "ready") {
    if (
      task.leaseOwner !== null ||
      task.leaseToken !== null ||
      task.leaseExpiresAt !== null ||
      (job.taskLeaseToken !== null && Number(job.taskAttemptNumber) !== taskAttemptCount) ||
      (job.taskLeaseToken === null && job.taskAttemptNumber !== null)
    ) {
      await fenceQueuedLocalWorkerJob(client, context, input, "orchestration_task_not_ready");
      return { kind: "no-job" };
    }
  } else {
    await fenceQueuedLocalWorkerJob(client, context, input, "orchestration_task_not_ready");
    return { kind: "no-job" };
  }

  const taskLeaseToken = randomUUID();
  const nextTaskAttempt = taskAttemptCount + 1;
  const attemptId = randomUUID();
  const leasedResult = await client.query(
    `UPDATE app.local_worker_jobs
     SET status = 'leased',
         attempt_count = attempt_count + 1,
         fencing_token = fencing_token + 1,
         lease_worker_id = $4::uuid,
         lease_started_at = now(),
         lease_expires_at = date_trunc(
           'milliseconds',
           now() + (LEAST($5::integer, max_runtime_ms) * interval '1 millisecond')
         ),
         task_lease_token = $6::uuid,
         task_attempt_number = $7
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND status = 'queued'
     RETURNING
       id::text AS "jobId",
       tenant_id::text AS "tenantId",
       workspace_id::text AS "workspaceId",
       task_digest AS "taskDigest",
       snapshot_id::text AS "snapshotId",
       workspace_revision AS "workspaceRevision",
       repository_commit AS "repositoryCommit",
       capability,
       snapshot_sha256 AS "snapshotSha256",
       snapshot_bytes AS "snapshotBytes",
       snapshot_files AS "snapshotFiles",
       fencing_token::text AS "fencingToken",
       floor(extract(epoch FROM lease_started_at) * 1000)::bigint AS "issuedAt",
       floor(extract(epoch FROM lease_expires_at) * 1000)::bigint AS "leaseExpiresAt",
       max_runtime_ms AS "maxRuntimeMs"`,
    [input.tenantId, input.workspaceId, candidate.jobId, input.workerId, INITIAL_LEASE_MS, taskLeaseToken, nextTaskAttempt],
  );
  const leased = leasedResult.rows[0] as Record<string, unknown> | undefined;
  if (!leased || leasedResult.rowCount !== 1) {
    throw new Error("The selected worker job could not be leased.");
  }

  const taskLease = await client.query(
    `UPDATE app.agent_tasks
     SET status = 'running',
         attempt_count = $5,
         lease_owner = $6,
         lease_token = $7::uuid,
         lease_expires_at = to_timestamp($8::numeric / 1000),
         error_code = NULL,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND orchestration_id = $3::uuid
       AND id = $4::uuid
       AND execution_target = 'local_worker'
       AND status = 'ready'
       AND lease_owner IS NULL
       AND lease_token IS NULL
       AND lease_expires_at IS NULL
     RETURNING id`,
    [
      input.tenantId, input.workspaceId, job.orchestrationId, job.taskId,
      nextTaskAttempt, input.workerId, taskLeaseToken, leased.leaseExpiresAt,
    ],
  );
  if (taskLease.rowCount !== 1) {
    throw new Error("The orchestration task lease could not be bound to the worker job.");
  }

  const attemptResult = await client.query(
    `INSERT INTO app.local_worker_job_attempts (
       id, tenant_id, workspace_id, job_id, worker_id,
       attempt_number, fencing_token, lease_expires_at
     )
     SELECT $1::uuid, tenant_id, workspace_id, id, lease_worker_id,
            attempt_count, fencing_token, lease_expires_at
     FROM app.local_worker_jobs
     WHERE tenant_id = $2::uuid
       AND workspace_id = $3::uuid
       AND id = $4::uuid
       AND status = 'leased'
       AND lease_worker_id = $5::uuid
       AND task_lease_token = $6::uuid
     RETURNING id::text AS "attemptId"`,
    [attemptId, input.tenantId, input.workspaceId, candidate.jobId, input.workerId, taskLeaseToken],
  );
  if (attemptResult.rowCount !== 1) {
    throw new Error("The worker job attempt could not be recorded.");
  }

  const number = (value: unknown, field: string): number => {
    const parsed = typeof value === "number" ? value : Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`Claimed worker job has invalid ${field}.`);
    return parsed;
  };
  const string = (value: unknown, field: string): string => {
    if (typeof value !== "string") throw new Error(`Claimed worker job has invalid ${field}.`);
    return value;
  };
  const nullableString = (value: unknown): string | null =>
    value === null || value === undefined ? null : string(value, "repositoryCommit");

  const response = {
    kind: "claimed" as const,
    job: {
      protocolVersion: 1,
      jobId: string(leased.jobId, "jobId"),
      attemptId,
      workerId: input.workerId,
      tenantId: string(leased.tenantId, "tenantId"),
      workspaceId: string(leased.workspaceId, "workspaceId"),
      taskDigest: string(leased.taskDigest, "taskDigest"),
      snapshotId: string(leased.snapshotId, "snapshotId"),
      workspaceRevision: number(leased.workspaceRevision, "workspaceRevision"),
      repositoryCommit: nullableString(leased.repositoryCommit),
      capability: "node_builtin_tests",
      snapshotSha256: string(leased.snapshotSha256, "snapshotSha256"),
      snapshotBytes: number(leased.snapshotBytes, "snapshotBytes"),
      snapshotFiles: number(leased.snapshotFiles, "snapshotFiles"),
      fencingToken: string(leased.fencingToken, "fencingToken"),
      issuedAt: number(leased.issuedAt, "issuedAt"),
      leaseExpiresAt: number(leased.leaseExpiresAt, "leaseExpiresAt"),
      heartbeatIntervalMs: Math.max(1_000, Math.min(HEARTBEAT_INTERVAL_MS, Math.floor((number(leased.leaseExpiresAt, "leaseExpiresAt") - number(leased.issuedAt, "issuedAt")) / 3))),
      maxRuntimeMs: number(leased.maxRuntimeMs, "maxRuntimeMs"),
    },
  };
  const validatedJob = LocalWorkerJobSchema.parse(response.job);
  return { kind: "claimed", job: validatedJob };
}


export type SubmitLocalWorkerJobResult =
  | { kind: "accepted"; resultId: string }
  | { kind: "stale" };

export interface LeasedLocalWorkerSnapshot {
  snapshotId: string;
  snapshotSha256: string;
  snapshotBytes: number;
  snapshotFiles: number;
}

export type RenewLocalWorkerJobLeaseResult =
  | { kind: "renewed"; leaseExpiresAt: number }
  | { kind: "runtime-limit"; leaseExpiresAt: number }
  | { kind: "stale" };

/**
 * Extends only the exact live job/attempt/fencing tuple. The new expiry is
 * capped at the immutable lease-start plus max_runtime_ms boundary.
 */
export async function renewLocalWorkerJobLease(
  client: DatabaseTransactionClient,
  input: { workerId: string; tenantId: string; workspaceId: string; jobId: string; attemptId: string; fencingToken: string },
): Promise<RenewLocalWorkerJobLeaseResult> {
  if (
    !UUID_PATTERN.test(input.workerId) ||
    !UUID_PATTERN.test(input.jobId) ||
    !UUID_PATTERN.test(input.attemptId) ||
    !/^\d{1,20}$/.test(input.fencingToken) ||
    BigInt(input.fencingToken) < 1n ||
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId)
  ) {
    throw new Error("Worker lease renewal identity is invalid.");
  }

  const context = await lockLocalWorkerJobContext(client, input);
  if (!context) return { kind: "stale" };
  const { orchestration, workspace, task, snapshot, grant, worker, job } = context;
  if (
    !["queued", "running"].includes(String(orchestration.status)) ||
    workspace.status !== "active" ||
    task.status !== "running" ||
    task.executionTarget !== "local_worker" ||
    task.leaseOwner !== input.workerId ||
    job.status !== "leased" ||
    job.leaseWorkerId !== input.workerId ||
    job.fencingToken !== input.fencingToken ||
    job.taskLeaseMatches !== true ||
    job.leaseLive !== true ||
    grant.consumedAt === null ||
    grant.consumedAt === undefined ||
    grant.revokedAt !== null ||
    grant.grantId !== job.executionGrantId ||
    grant.snapshotId !== job.snapshotId ||
    grant.snapshotSha256 !== job.snapshotSha256 ||
    Number(grant.workspaceRevision) !== Number(job.workspaceRevision) ||
    grant.capability !== job.capability ||
    grant.taskDigest !== job.taskDigest ||
    grant.grantedBySubject !== job.executionGrantActorSubject ||
    snapshot.status !== "committed" ||
    snapshot.snapshotId !== job.snapshotId ||
    snapshot.snapshotSha256 !== job.snapshotSha256 ||
    Number(snapshot.workspaceRevision) !== Number(job.workspaceRevision) ||
    Number(snapshot.currentWorkspaceRevision) !== Number(job.workspaceRevision) ||
    Number(snapshot.snapshotBytes) !== Number(job.snapshotBytes) ||
    Number(snapshot.snapshotFiles) !== Number(job.snapshotFiles) ||
    snapshot.repositoryCommit !== job.repositoryCommit ||
    Number(workspace.revision) !== Number(job.workspaceRevision) ||
    worker === null ||
    !["active", "paused"].includes(String(worker.status)) ||
    !Array.isArray(worker.capabilities) ||
    !worker.capabilities.includes("node_builtin_tests")
  ) return { kind: "stale" };

  const attemptResult = await client.query(
    `SELECT id::text AS "attemptId",
            status,
            lease_expires_at AS "leaseExpiresAt"
     FROM app.local_worker_job_attempts
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND job_id = $3::uuid
       AND id = $4::uuid
       AND worker_id = $5::uuid
       AND fencing_token = $6::bigint
       AND status = 'leased'
       AND lease_expires_at = $7::timestamptz
     FOR UPDATE`,
    [
      input.tenantId, input.workspaceId, input.jobId, input.attemptId,
      input.workerId, input.fencingToken, job.leaseExpiresAt,
    ],
  );
  if (attemptResult.rowCount !== 1) return { kind: "stale" };

  const nextExpiryResult = await client.query(
    `SELECT
       floor(extract(epoch FROM lease_expires_at) * 1000)::bigint AS "currentLeaseExpiresAt",
       floor(extract(epoch FROM GREATEST(
         lease_expires_at,
         LEAST(
           now() + ($4::integer * interval '1 millisecond'),
           lease_started_at + (max_runtime_ms * interval '1 millisecond')
         )
       )) * 1000)::bigint AS "nextLeaseExpiresAt",
       floor(extract(epoch FROM (
         lease_started_at + (max_runtime_ms * interval '1 millisecond')
       )) * 1000)::bigint AS "maxRuntimeExpiresAt"
     FROM app.local_worker_jobs
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND status = 'leased'
       AND lease_worker_id = $5::uuid
       AND fencing_token = $6::bigint
       AND task_lease_token = $7::uuid`,
    [
      input.tenantId, input.workspaceId, input.jobId, INITIAL_LEASE_MS,
      input.workerId, input.fencingToken, job.taskLeaseToken,
    ],
  );
  const expiry = nextExpiryResult.rows[0] as {
    currentLeaseExpiresAt?: unknown;
    nextLeaseExpiresAt?: unknown;
    maxRuntimeExpiresAt?: unknown;
  } | undefined;
  const currentExpiry = Number(expiry?.currentLeaseExpiresAt);
  const nextExpiry = Number(expiry?.nextLeaseExpiresAt);
  if (!Number.isSafeInteger(currentExpiry) || !Number.isSafeInteger(nextExpiry)) {
    throw new Error("Worker lease renewal returned invalid expiry values.");
  }
  const maxRuntimeExpiry = Number(expiry?.maxRuntimeExpiresAt);
  if (!Number.isSafeInteger(maxRuntimeExpiry)) {
    throw new Error("Worker lease renewal returned an invalid runtime ceiling.");
  }
  if (maxRuntimeExpiry <= currentExpiry) {
    return { kind: "runtime-limit", leaseExpiresAt: currentExpiry };
  }
  if (nextExpiry <= currentExpiry) {
    return { kind: "renewed", leaseExpiresAt: currentExpiry };
  }

  const jobUpdated = await client.query(
    `UPDATE app.local_worker_jobs
     SET lease_expires_at = to_timestamp($7::numeric / 1000)
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND status = 'leased'
       AND lease_worker_id = $4::uuid
       AND fencing_token = $5::bigint
       AND task_lease_token = $6::uuid
     RETURNING id`,
    [
      input.tenantId, input.workspaceId, input.jobId, input.workerId,
      input.fencingToken, job.taskLeaseToken, nextExpiry,
    ],
  );
  const taskUpdated = await client.query(
    `UPDATE app.agent_tasks
     SET lease_expires_at = to_timestamp($8::numeric / 1000),
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND orchestration_id = $3::uuid
       AND id = $4::uuid
       AND status = 'running'
       AND lease_owner = $5
       AND lease_token = $6::uuid
       AND attempt_count = $7
     RETURNING id`,
    [
      input.tenantId, input.workspaceId, job.orchestrationId, job.taskId,
      input.workerId, job.taskLeaseToken, job.taskAttemptNumber, nextExpiry,
    ],
  );
  const attemptUpdated = await client.query(
    `UPDATE app.local_worker_job_attempts
     SET lease_expires_at = to_timestamp($7::numeric / 1000)
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND job_id = $3::uuid
       AND id = $4::uuid
       AND worker_id = $5::uuid
       AND fencing_token = $6::bigint
       AND status = 'leased'
     RETURNING id`,
    [
      input.tenantId, input.workspaceId, input.jobId, input.attemptId,
      input.workerId, input.fencingToken, nextExpiry,
    ],
  );
  if (jobUpdated.rowCount !== 1 || taskUpdated.rowCount !== 1 || attemptUpdated.rowCount !== 1) {
    throw new Error("The worker job, task lease and attempt lease must renew together.");
  }
  return { kind: "renewed", leaseExpiresAt: nextExpiry };
}


export async function submitLocalWorkerJobResult(
  client: DatabaseTransactionClient,
  input: {
    workerId: string;
    tenantId: string;
    workspaceId: string;
    result: LocalWorkerResult;
  },
): Promise<SubmitLocalWorkerJobResult> {
  const result = input.result;
  if (
    !UUID_PATTERN.test(input.workerId) ||
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    result.workerId !== input.workerId
  ) {
    throw new Error("Worker result identity is invalid.");
  }

  const context = await lockLocalWorkerJobContext(client, {
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    jobId: result.jobId,
    workerId: input.workerId,
  });
  if (!context) return { kind: "stale" };
  const { orchestration, workspace, task, snapshot, grant, worker, job } = context;
  // Paused workers may finish an existing lease. Revoked workers may not
  // submit new evidence. Workspace suspension fences both new and late work.
  if (
    workspace.status !== "active" ||
    worker === null || (worker.status !== "active" && worker.status !== "paused")
  ) return { kind: "stale" };

  const canonicalResult = JSON.stringify(result);
  const resultSha256 = createHash("sha256").update(canonicalResult, "utf8").digest("hex");

  // Idempotent acknowledgement replay is checked after acquiring the same
  // parent lock chain, but before requiring a still-live task lease.
  const priorResult = await client.query(
    `SELECT result.id::text AS "resultId", attempt.result_sha256 AS "resultSha256"
     FROM app.local_worker_job_results AS result
     INNER JOIN app.local_worker_job_attempts AS attempt
       ON attempt.tenant_id = result.tenant_id
      AND attempt.workspace_id = result.workspace_id
      AND attempt.job_id = result.job_id
      AND attempt.id = result.attempt_id
     WHERE result.tenant_id = $1::uuid
       AND result.workspace_id = $2::uuid
       AND result.job_id = $3::uuid
       AND result.attempt_id = $4::uuid
       AND result.worker_id = $5::uuid
       AND result.fencing_token = $6::bigint
     FOR UPDATE OF attempt`,
    [input.tenantId, input.workspaceId, result.jobId, result.attemptId, input.workerId, result.fencingToken],
  );
  if (priorResult.rowCount === 1) {
    const prior = priorResult.rows[0] as { resultId?: unknown; resultSha256?: unknown };
    if (typeof prior.resultId === "string" && prior.resultSha256 === resultSha256) {
      return { kind: "accepted", resultId: prior.resultId };
    }
    return { kind: "stale" };
  }

  if (
    !["queued", "running"].includes(String(orchestration.status)) ||
    task.status !== "running" ||
    task.executionTarget !== "local_worker" ||
    task.leaseOwner !== input.workerId ||
    job.status !== "leased" ||
    job.leaseWorkerId !== input.workerId ||
    job.fencingToken !== result.fencingToken ||
    job.taskLeaseMatches !== true ||
    job.leaseLive !== true ||
    grant.consumedAt === null ||
    grant.consumedAt === undefined ||
    grant.revokedAt !== null ||
    grant.grantId !== job.executionGrantId ||
    grant.snapshotId !== job.snapshotId ||
    grant.snapshotSha256 !== job.snapshotSha256 ||
    Number(grant.workspaceRevision) !== Number(job.workspaceRevision) ||
    grant.capability !== job.capability ||
    grant.taskDigest !== job.taskDigest ||
    grant.grantedBySubject !== job.executionGrantActorSubject ||
    snapshot.status !== "committed" ||
    snapshot.snapshotId !== job.snapshotId ||
    snapshot.snapshotSha256 !== job.snapshotSha256 ||
    Number(snapshot.workspaceRevision) !== Number(job.workspaceRevision) ||
    Number(snapshot.currentWorkspaceRevision) !== Number(job.workspaceRevision) ||
    Number(snapshot.snapshotBytes) !== Number(job.snapshotBytes) ||
    Number(snapshot.snapshotFiles) !== Number(job.snapshotFiles) ||
    snapshot.repositoryCommit !== job.repositoryCommit ||
    Number(workspace.revision) !== Number(job.workspaceRevision) ||
    job.capability !== result.capability ||
    job.snapshotSha256 !== result.snapshotSha256 ||
    !Array.isArray(worker.capabilities) ||
    !worker.capabilities.includes("node_builtin_tests")
  ) return { kind: "stale" };

  const attemptResult = await client.query(
    `SELECT id::text AS "attemptId"
     FROM app.local_worker_job_attempts
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND job_id = $3::uuid
       AND id = $4::uuid
       AND worker_id = $5::uuid
       AND fencing_token = $6::bigint
       AND status = 'leased'
       AND lease_expires_at = $7::timestamptz
     FOR UPDATE`,
    [
      input.tenantId, input.workspaceId, result.jobId, result.attemptId,
      input.workerId, result.fencingToken, job.leaseExpiresAt,
    ],
  );
  if (attemptResult.rowCount !== 1) return { kind: "stale" };

  const resultId = randomUUID();
  const inserted = await client.query(
    `INSERT INTO app.local_worker_job_results (
       id, tenant_id, workspace_id, job_id, attempt_id, worker_id,
       fencing_token, capability, status, exit_code, snapshot_sha256,
       duration_ms, runtime_id, stdout, stderr, artifacts
     ) VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
       $7::bigint, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb
     )
     RETURNING id::text AS "resultId"`,
    [
      resultId, input.tenantId, input.workspaceId, result.jobId, result.attemptId,
      input.workerId, result.fencingToken, result.capability, result.status,
      result.exitCode, result.snapshotSha256, result.durationMs, result.runtimeId,
      result.stdout, result.stderr, JSON.stringify(result.artifacts),
    ],
  );
  if (inserted.rowCount !== 1) {
    throw new Error("The immutable worker result could not be recorded.");
  }

  const completedAt = new Date().toISOString();
  const attemptUpdate = await client.query(
    `UPDATE app.local_worker_job_attempts
     SET status = $7,
         completed_at = $8::timestamptz,
         result_sha256 = $9
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND job_id = $3::uuid
       AND id = $4::uuid
       AND worker_id = $5::uuid
       AND fencing_token = $6::bigint
       AND status = 'leased'
     RETURNING id`,
    [
      input.tenantId, input.workspaceId, result.jobId, result.attemptId,
      input.workerId, result.fencingToken, result.status,
      completedAt, resultSha256,
    ],
  );
  if (attemptUpdate.rowCount !== 1) {
    throw new Error("The matching worker attempt could not be completed.");
  }

  const jobUpdate = await client.query(
    `UPDATE app.local_worker_jobs
     SET status = $7,
         lease_worker_id = NULL,
         lease_expires_at = NULL,
         completed_at = $8::timestamptz,
         error_code = CASE WHEN $7 = 'failed' THEN 'worker_execution_failed' ELSE NULL END
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND status = 'leased'
       AND lease_worker_id = $4::uuid
       AND fencing_token = $5::bigint
       AND task_lease_token = $9::uuid
     RETURNING id`,
    [
      input.tenantId, input.workspaceId, result.jobId, input.workerId,
      result.fencingToken, result.attemptId, result.status, completedAt, job.taskLeaseToken,
    ],
  );
  if (jobUpdate.rowCount !== 1) {
    throw new Error("The matching worker job could not be completed.");
  }

  // A worker capability result is evidence, not task acceptance. Keep the
  // orchestration task running and release only the worker lease. Axiom must
  // inspect the immutable result against the task's complete acceptance brief
  // before a separate acceptance operation can complete or retry the task.
  const taskUpdate = await client.query(
    `UPDATE app.agent_tasks
     SET status = 'running',
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         completed_at = NULL,
         error_code = 'local_worker_evidence_pending_acceptance',
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND orchestration_id = $3::uuid
       AND id = $4::uuid
       AND status = 'running'
       AND execution_target = 'local_worker'
       AND lease_owner = $5
       AND lease_token = $6::uuid
       AND attempt_count = $7
     RETURNING id`,
    [
      input.tenantId, input.workspaceId, job.orchestrationId, job.taskId,
      input.workerId, job.taskLeaseToken, job.taskAttemptNumber,
    ],
  );
  if (taskUpdate.rowCount !== 1) {
    throw new Error("The orchestration task could not be released for acceptance review.");
  }

  if (typeof job.orchestrationId !== "string") throw new Error("Worker job orchestration identity is invalid.");
  await refreshOrchestrationStatus(client, input.tenantId, input.workspaceId, job.orchestrationId);
  return { kind: "accepted", resultId };
}



export async function getLeasedLocalWorkerSnapshot(
  client: DatabaseTransactionClient,
  input: { workerId: string; tenantId: string; workspaceId: string; jobId: string; attemptId: string; fencingToken: string },
): Promise<LeasedLocalWorkerSnapshot | null> {
  if (
    !UUID_PATTERN.test(input.workerId) ||
    !UUID_PATTERN.test(input.jobId) ||
    !UUID_PATTERN.test(input.attemptId) ||
    !/^\d{1,20}$/.test(input.fencingToken) ||
    BigInt(input.fencingToken) < 1n ||
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId)
  ) {
    throw new Error("Worker snapshot transfer identity is invalid.");
  }

  const context = await lockLocalWorkerJobContext(client, input);
  if (!context) return null;
  const { orchestration, workspace, task, snapshot, grant, worker, job } = context;
  if (
    !["queued", "running"].includes(String(orchestration.status)) ||
    workspace.status !== "active" ||
    task.status !== "running" ||
    task.executionTarget !== "local_worker" ||
    job.status !== "leased" ||
    job.leaseWorkerId !== input.workerId ||
    job.fencingToken !== input.fencingToken ||
    job.taskLeaseMatches !== true ||
    job.leaseLive !== true ||
    grant.consumedAt === null ||
    grant.consumedAt === undefined ||
    grant.revokedAt !== null ||
    grant.grantId !== job.executionGrantId ||
    grant.snapshotId !== job.snapshotId ||
    grant.snapshotSha256 !== job.snapshotSha256 ||
    Number(grant.workspaceRevision) !== Number(job.workspaceRevision) ||
    grant.capability !== job.capability ||
    grant.taskDigest !== job.taskDigest ||
    grant.grantedBySubject !== job.executionGrantActorSubject ||
    snapshot.status !== "committed" ||
    snapshot.snapshotId !== job.snapshotId ||
    snapshot.snapshotSha256 !== job.snapshotSha256 ||
    Number(snapshot.workspaceRevision) !== Number(job.workspaceRevision) ||
    Number(snapshot.currentWorkspaceRevision) !== Number(job.workspaceRevision) ||
    Number(snapshot.snapshotBytes) !== Number(job.snapshotBytes) ||
    Number(snapshot.snapshotFiles) !== Number(job.snapshotFiles) ||
    snapshot.repositoryCommit !== job.repositoryCommit ||
    Number(workspace.revision) !== Number(job.workspaceRevision) ||
    worker === null || worker.status !== "active" ||
    !Array.isArray(worker.capabilities) ||
    !worker.capabilities.includes("node_builtin_tests")
  ) return null;

  const attempt = await client.query(
    `SELECT id
     FROM app.local_worker_job_attempts
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND job_id = $3::uuid
       AND id = $4::uuid
       AND worker_id = $5::uuid
       AND fencing_token = $6::bigint
       AND status = 'leased'
       AND lease_expires_at = $7::timestamptz
     FOR UPDATE`,
    [
      input.tenantId, input.workspaceId, input.jobId, input.attemptId,
      input.workerId, input.fencingToken, job.leaseExpiresAt,
    ],
  );
  if (attempt.rowCount !== 1) return null;

  const snapshotBytes = Number(snapshot.snapshotBytes);
  const snapshotFiles = Number(snapshot.snapshotFiles);
  if (
    !Number.isSafeInteger(snapshotBytes) || snapshotBytes < 1 || snapshotBytes > 20_000_000 ||
    !Number.isSafeInteger(snapshotFiles) || snapshotFiles < 1 || snapshotFiles > 400
  ) {
    throw new Error("The leased worker snapshot metadata is invalid.");
  }
  return {
    snapshotId: String(snapshot.snapshotId),
    snapshotSha256: String(snapshot.snapshotSha256),
    snapshotBytes,
    snapshotFiles,
  };
}



export interface RecoverExpiredLocalWorkerJobsResult {
  recovered: number;
  requeued: number;
  exhausted: number;
}

/**
 * Reconciles expired leases in bounded batches. The old attempt is made
 * terminal before the job is requeued, satisfying the database state machine.
 * Jobs at their retry ceiling are cancelled with an explicit exhaustion code
 * rather than left permanently queued and unclaimable.
 */
export async function recoverExpiredLocalWorkerJobs(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; limit?: number },
): Promise<RecoverExpiredLocalWorkerJobsResult> {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    (input.limit !== undefined &&
      (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100))
  ) {
    throw new Error("Worker lease recovery scope or batch limit is invalid.");
  }
  const limit = input.limit ?? 25;
  const candidates = await client.query(
    `SELECT
       job.id::text AS "jobId",
       job.lease_worker_id::text AS "workerId",
       job.fencing_token::text AS "fencingToken",
       job.attempt_count AS "attemptCount",
       job.max_attempts AS "maxAttempts",
       attempt.id::text AS "attemptId",
       worker.paired_by_subject AS "actorSubject"
     FROM app.local_worker_jobs AS job
     INNER JOIN app.local_worker_job_attempts AS attempt
       ON attempt.tenant_id = job.tenant_id
      AND attempt.workspace_id = job.workspace_id
      AND attempt.job_id = job.id
      AND attempt.worker_id = job.lease_worker_id
      AND attempt.fencing_token = job.fencing_token
      AND attempt.status = 'leased'
      AND attempt.lease_expires_at = job.lease_expires_at
     INNER JOIN app.local_workers AS worker
       ON worker.tenant_id = job.tenant_id
      AND worker.workspace_id = job.workspace_id
      AND worker.id = job.lease_worker_id
     WHERE job.tenant_id = $1::uuid
       AND job.workspace_id = $2::uuid
       AND job.status = 'leased'
       AND job.lease_expires_at <= now()
     ORDER BY job.lease_expires_at ASC, job.id ASC
     LIMIT $3
     FOR UPDATE OF job, attempt SKIP LOCKED`,
    [input.tenantId, input.workspaceId, limit],
  );

  let requeued = 0;
  let exhausted = 0;
  for (const raw of candidates.rows as Array<Record<string, unknown>>) {
    const jobId = raw.jobId;
    const workerId = raw.workerId;
    const attemptId = raw.attemptId;
    const actorSubject = raw.actorSubject;
    const fencingToken = raw.fencingToken;
    const attemptCount = Number(raw.attemptCount);
    const maxAttempts = Number(raw.maxAttempts);
    if (
      typeof jobId !== "string" || !UUID_PATTERN.test(jobId) ||
      typeof workerId !== "string" || !UUID_PATTERN.test(workerId) ||
      typeof attemptId !== "string" || !UUID_PATTERN.test(attemptId) ||
      typeof actorSubject !== "string" || actorSubject.length < 1 ||
      typeof fencingToken !== "string" || !/^[1-9][0-9]{0,18}$/.test(fencingToken) ||
      !Number.isSafeInteger(attemptCount) || attemptCount < 1 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || attemptCount > maxAttempts
    ) {
      throw new Error("Expired worker lease metadata is invalid.");
    }

    const attemptsExhausted = attemptCount >= maxAttempts;
    const nextAttemptStatus = attemptsExhausted ? "cancelled" : "expired";
    const nextJobStatus = attemptsExhausted ? "cancelled" : "queued";
    const attemptUpdate = await client.query(
      `UPDATE app.local_worker_job_attempts
       SET status = $7, completed_at = now()
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND job_id = $3::uuid
         AND id = $4::uuid
         AND worker_id = $5::uuid
         AND fencing_token = $6::bigint
         AND status = 'leased'
       RETURNING id`,
      [input.tenantId, input.workspaceId, jobId, attemptId, workerId, fencingToken, nextAttemptStatus],
    );
    if (attemptUpdate.rowCount !== 1) {
      throw new Error("The expired worker attempt could not be finalized.");
    }

    const jobUpdate = await client.query(
      `UPDATE app.local_worker_jobs
       SET status = $7,
           lease_worker_id = NULL,
           lease_started_at = NULL,
           lease_expires_at = NULL,
           completed_at = CASE WHEN $7 = 'cancelled' THEN now() ELSE NULL END,
           error_code = $8
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND id = $3::uuid
         AND status = 'leased'
         AND lease_worker_id = $4::uuid
         AND fencing_token = $5::bigint
         AND lease_expires_at <= now()
         AND EXISTS (
           SELECT 1 FROM app.local_worker_job_attempts attempt
           WHERE attempt.tenant_id = $1::uuid
             AND attempt.workspace_id = $2::uuid
             AND attempt.job_id = $3::uuid
             AND attempt.id = $6::uuid
             AND attempt.status = $9
         )
       RETURNING id`,
      [
        input.tenantId, input.workspaceId, jobId, workerId, fencingToken, attemptId,
        nextJobStatus,
        attemptsExhausted ? "worker_attempts_exhausted" : "worker_lease_expired",
        nextAttemptStatus,
      ],
    );
    if (jobUpdate.rowCount !== 1) {
      throw new Error("The expired worker job could not be reconciled.");
    }

    await client.query(
      `INSERT INTO app.audit_events (
         tenant_id, actor_subject, workspace_id, event_type, details, occurred_at
       ) VALUES (
         $1::uuid, $2, $3::uuid, 'worker.job_lease_expired',
         $4::jsonb, now()
       )`,
      [
        input.tenantId,
        actorSubject,
        input.workspaceId,
        JSON.stringify({
          jobId,
          attemptId,
          previousFencingToken: fencingToken,
          nextStatus: nextJobStatus,
          attemptsExhausted,
        }),
      ],
    );

    if (attemptsExhausted) exhausted += 1;
    else requeued += 1;
  }

  return { recovered: requeued + exhausted, requeued, exhausted };
}


export type CancelLocalWorkerJobResult =
  | { kind: "cancelled" }
  | { kind: "already-terminal" }
  | { kind: "not-found" };

/** Cancels one workspace job and its active attempt with a durable audit event. */

export type RevokeLocalWorkerResult =
  | { kind: "revoked"; cancelledJobs: number; timedOutTasks: number }
  | { kind: "already-revoked" }
  | { kind: "not-found" }
  | { kind: "retryable-conflict" };

export async function revokeLocalWorker(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; workerId: string; actorSubject: string },
): Promise<RevokeLocalWorkerResult> {
  if (!isValidTenantId(input.tenantId) || !isValidTenantId(input.workspaceId) ||
      !UUID_PATTERN.test(input.workerId) || typeof input.actorSubject !== "string" ||
      input.actorSubject.length < 1 || input.actorSubject.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(input.actorSubject)) {
    throw new Error("Worker revocation identity is invalid.");
  }
  type Identity = { jobId: string; orchestrationId: string; taskId: string; snapshotId: string; executionGrantId: string };
  const discover = async (): Promise<Identity[]> => {
    const r = await client.query(
      "SELECT id::text AS \"jobId\", orchestration_id::text AS \"orchestrationId\", " +
      "task_id::text AS \"taskId\", snapshot_id::text AS \"snapshotId\", " +
      "execution_grant_id::text AS \"executionGrantId\" FROM app.local_worker_jobs " +
      "WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid " +
      "AND lease_worker_id = $3::uuid AND status = 'leased' ORDER BY id",
      [input.tenantId, input.workspaceId, input.workerId],
    );
    return r.rows as Identity[];
  };
  const initial = await discover();
  for (const row of initial) {
    for (const id of [row.jobId, row.orchestrationId, row.taskId, row.snapshotId, row.executionGrantId]) {
      if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new Error("Leased worker job provenance is invalid.");
    }
  }
  const sorted = (xs: string[]) => [...new Set(xs)].sort();
  const orchestrationIds = sorted(initial.map((x) => x.orchestrationId));
  const taskIds = sorted(initial.map((x) => x.taskId));
  const snapshotIds = sorted(initial.map((x) => x.snapshotId));
  const grantIds = sorted(initial.map((x) => x.executionGrantId));
  if (orchestrationIds.length) {
    const r = await client.query(
      "SELECT id FROM app.agent_orchestrations WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid " +
      "AND id=ANY($3::uuid[]) ORDER BY id FOR UPDATE",
      [input.tenantId, input.workspaceId, orchestrationIds],
    );
    if (r.rowCount !== orchestrationIds.length) throw new Error("Worker orchestration parent changed.");
  }
  const workspace = await client.query(
    "SELECT id FROM app.workspaces WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE",
    [input.tenantId, input.workspaceId],
  );
  if (workspace.rowCount !== 1) return { kind: "not-found" };
  if (taskIds.length) {
    const r = await client.query(
      "SELECT id FROM app.agent_tasks WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid " +
      "AND id=ANY($3::uuid[]) ORDER BY id FOR UPDATE",
      [input.tenantId, input.workspaceId, taskIds],
    );
    if (r.rowCount !== taskIds.length) throw new Error("Worker task parent changed.");
  }
  if (snapshotIds.length) {
    const r = await client.query(
      "SELECT id FROM app.workspace_snapshots WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid " +
      "AND id=ANY($3::uuid[]) ORDER BY id FOR SHARE",
      [input.tenantId, input.workspaceId, snapshotIds],
    );
    if (r.rowCount !== snapshotIds.length) throw new Error("Worker snapshot parent changed.");
  }
  if (grantIds.length) {
    const r = await client.query(
      "SELECT id FROM app.local_worker_execution_grants WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid " +
      "AND id=ANY($3::uuid[]) ORDER BY id FOR UPDATE",
      [input.tenantId, input.workspaceId, grantIds],
    );
    if (r.rowCount !== grantIds.length) throw new Error("Worker execution grant changed.");
  }
  const workerResult = await client.query(
    "SELECT status FROM app.local_workers WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid " +
    "AND id=$3::uuid FOR UPDATE",
    [input.tenantId, input.workspaceId, input.workerId],
  );
  const worker = workerResult.rows[0] as { status?: unknown } | undefined;
  if (!worker) return { kind: "not-found" };
  if (worker.status === "revoked" && initial.length === 0) return { kind: "already-revoked" };
  if (!["active", "paused", "revoked"].includes(String(worker.status))) throw new Error("Worker lifecycle state is invalid.");

  const current = await discover();
  const key = (x: Identity) => [x.jobId, x.orchestrationId, x.taskId, x.snapshotId, x.executionGrantId].join(":");
  if (current.length !== initial.length || current.some((x, i) => key(x) !== key(initial[i]!))) {
    return { kind: "retryable-conflict" };
  }

  const jobIds = initial.map((x) => x.jobId).sort();
  const jobsResult = jobIds.length ? await client.query(
    "SELECT id::text AS \"jobId\", orchestration_id::text AS \"orchestrationId\", " +
    "task_id::text AS \"taskId\", lease_worker_id::text AS \"leaseWorkerId\", " +
    "fencing_token::text AS \"fencingToken\", lease_expires_at AS \"leaseExpiresAt\", " +
    "task_lease_token::text AS \"taskLeaseToken\", task_attempt_number AS \"taskAttemptNumber\", status " +
    "FROM app.local_worker_jobs WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid " +
    "AND id=ANY($3::uuid[]) ORDER BY id FOR UPDATE",
    [input.tenantId, input.workspaceId, jobIds],
  ) : { rows: [], rowCount: 0 };
  const jobs = jobsResult.rows as Array<Record<string, unknown>>;
  if (jobs.length !== jobIds.length || jobs.some((j) =>
    j.status !== "leased" || j.leaseWorkerId !== input.workerId
  )) return { kind: "retryable-conflict" };
  if (jobs.some((j) =>
    typeof j.fencingToken !== "string" || typeof j.taskLeaseToken !== "string" ||
    !Number.isSafeInteger(Number(j.taskAttemptNumber)) ||
    (typeof j.leaseExpiresAt !== "string" && !(j.leaseExpiresAt instanceof Date))
  )) throw new Error("Worker job lease provenance is invalid.");

  const attemptsResult = jobIds.length ? await client.query(
    "SELECT id::text AS \"attemptId\", job_id::text AS \"jobId\", " +
    "worker_id::text AS \"workerId\", fencing_token::text AS \"fencingToken\" " +
    "FROM app.local_worker_job_attempts WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid " +
    "AND job_id=ANY($3::uuid[]) AND status='leased' ORDER BY job_id,id FOR UPDATE",
    [input.tenantId, input.workspaceId, jobIds],
  ) : { rows: [], rowCount: 0 };
  const attempts = attemptsResult.rows as Array<Record<string, unknown>>;
  const byJob = new Map<string, Record<string, unknown>>();
  for (const a of attempts) {
    if (typeof a.jobId !== "string" || byJob.has(a.jobId)) throw new Error("Ambiguous active worker attempt.");
    byJob.set(a.jobId, a);
  }
  if (attempts.length !== jobIds.length) return { kind: "retryable-conflict" };
  for (const j of jobs) {
    const a = byJob.get(String(j.jobId));
    if (!a || a.workerId !== input.workerId || a.fencingToken !== j.fencingToken) {
      return { kind: "retryable-conflict" };
    }
  }

  await client.query("SELECT set_config('app.orchestration_actor_kind', 'user', true)");
  const cancelledJobs: string[] = [];
  const cancelledAttempts: string[] = [];
  const timedOutTasks: string[] = [];
  const affected = new Set<string>();
  for (const j of jobs) {
    const a = byJob.get(String(j.jobId))!;
    const attemptUpdate = await client.query(
      "UPDATE app.local_worker_job_attempts SET status='cancelled', completed_at=now() " +
      "WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid AND id=$3::uuid AND job_id=$4::uuid " +
      "AND worker_id=$5::uuid AND fencing_token=$6::bigint AND status='leased' RETURNING id",
      [input.tenantId, input.workspaceId, a.attemptId, j.jobId, input.workerId, j.fencingToken],
    );
    if (attemptUpdate.rowCount !== 1) throw new Error("Worker attempt cancellation failed.");
    cancelledAttempts.push(String(a.attemptId));

    const jobUpdate = await client.query(
      "UPDATE app.local_worker_jobs SET status='cancelled', lease_worker_id=NULL, lease_started_at=NULL, " +
      "lease_expires_at=NULL, completed_at=now(), error_code='local_worker_revoked' " +
      "WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid AND id=$3::uuid AND status='leased' " +
      "AND lease_worker_id=$4::uuid AND fencing_token=$5::bigint AND task_lease_token=$6::uuid " +
      "AND task_attempt_number=$7 RETURNING id",
      [input.tenantId, input.workspaceId, j.jobId, input.workerId, j.fencingToken, j.taskLeaseToken, j.taskAttemptNumber],
    );
    if (jobUpdate.rowCount !== 1) throw new Error("Worker job cancellation failed.");
    cancelledJobs.push(String(j.jobId));

    const taskUpdate = await client.query(
      "UPDATE app.agent_tasks SET status='timed-out', error_code='local_worker_revoked', " +
      "lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL, completed_at=now(), updated_at=now() " +
      "WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid AND orchestration_id=$3::uuid AND id=$4::uuid " +
      "AND status='running' AND execution_target='local_worker' AND lease_owner=$5::text " +
      "AND lease_token=$6::uuid AND attempt_count=$7 AND lease_expires_at=$8::timestamptz RETURNING id",
      [input.tenantId, input.workspaceId, j.orchestrationId, j.taskId, input.workerId, j.taskLeaseToken, j.taskAttemptNumber, j.leaseExpiresAt],
    );
    if (taskUpdate.rowCount === 1) {
      timedOutTasks.push(String(j.taskId));
      affected.add(String(j.orchestrationId));
    }
  }
  for (const id of [...affected].sort()) {
    await refreshOrchestrationStatus(client, input.tenantId, input.workspaceId, id);
  }
  if (worker.status !== "revoked") {
    const updated = await client.query(
      "UPDATE app.local_workers SET status='revoked', revoked_at=COALESCE(revoked_at,now()) " +
      "WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid AND id=$3::uuid " +
      "AND status IN ('active','paused') RETURNING id",
      [input.tenantId, input.workspaceId, input.workerId],
    );
    if (updated.rowCount !== 1) throw new Error("Worker revocation failed.");
  }
  await client.query(
    "INSERT INTO app.audit_events (tenant_id,actor_subject,workspace_id,event_type,details,occurred_at) " +
    "VALUES ($1::uuid,$2,$3::uuid,$4,$5::jsonb,now())",
    [
      input.tenantId, input.actorSubject, input.workspaceId,
      worker.status === "revoked" ? "worker.revocation_reconciled" : "worker.revoked",
      JSON.stringify({ workerId: input.workerId, previousStatus: worker.status, cancelledJobs, cancelledAttempts, timedOutTasks }),
    ],
  );
  return { kind: "revoked", cancelledJobs: cancelledJobs.length, timedOutTasks: timedOutTasks.length };
}



export async function cancelLocalWorkerJob(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    jobId: string;
    actorSubject: string;
  },
): Promise<CancelLocalWorkerJobResult> {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    !UUID_PATTERN.test(input.jobId) ||
    typeof input.actorSubject !== "string" ||
    input.actorSubject.length < 1 ||
    input.actorSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.actorSubject)
  ) {
    throw new Error("Worker job cancellation identity is invalid.");
  }

  const identityResult = await client.query(
    `SELECT lease_worker_id::text AS "workerId"
     FROM app.local_worker_jobs
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid`,
    [input.tenantId, input.workspaceId, input.jobId],
  );
  const identity = identityResult.rows[0] as { workerId?: unknown } | undefined;
  if (!identity) return { kind: "not-found" };
  const workerId = typeof identity.workerId === "string" ? identity.workerId : undefined;
  const context = await lockLocalWorkerJobContext(client, {
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    ...(workerId ? { workerId } : {}),
  });
  if (!context) return { kind: "not-found" };
  const { orchestration, task, job } = context;
  if (job.status !== "queued" && job.status !== "leased") {
    return { kind: "already-terminal" };
  }

  let cancelledAttemptId: string | null = null;
  if (job.status === "leased") {
    if (!workerId || job.leaseWorkerId !== workerId || typeof job.fencingToken !== "string") {
      throw new Error("The active worker lease identity is invalid.");
    }
    const attempt = await client.query(
      `SELECT id::text AS "attemptId"
       FROM app.local_worker_job_attempts
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND job_id = $3::uuid
         AND worker_id = $4::uuid
         AND fencing_token = $5::bigint
         AND status = 'leased'
       FOR UPDATE`,
      [input.tenantId, input.workspaceId, input.jobId, workerId, job.fencingToken],
    );
    const attemptRow = attempt.rows[0] as { attemptId?: unknown } | undefined;
    if (attempt.rowCount !== 1 || typeof attemptRow?.attemptId !== "string") {
      throw new Error("The active worker attempt could not be cancelled.");
    }
    cancelledAttemptId = attemptRow.attemptId;
    const attemptUpdate = await client.query(
      `UPDATE app.local_worker_job_attempts
       SET status = 'cancelled', completed_at = now()
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND job_id = $3::uuid
         AND id = $4::uuid
         AND worker_id = $5::uuid
         AND fencing_token = $6::bigint
         AND status = 'leased'
       RETURNING id`,
      [input.tenantId, input.workspaceId, input.jobId, cancelledAttemptId, workerId, job.fencingToken],
    );
    if (attemptUpdate.rowCount !== 1) {
      throw new Error("The active worker attempt could not be cancelled.");
    }
  }

  const updated = await client.query(
    `UPDATE app.local_worker_jobs
     SET status = 'cancelled',
         lease_worker_id = NULL,
         lease_started_at = NULL,
         lease_expires_at = NULL,
         completed_at = now(),
         error_code = 'cancelled_by_workspace_owner'
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND status IN ('queued', 'leased')
     RETURNING id`,
    [input.tenantId, input.workspaceId, input.jobId],
  );
  if (updated.rowCount !== 1) {
    throw new Error("The worker job could not be cancelled.");
  }

  await client.query("SELECT set_config('app.orchestration_actor_kind', 'user', true)");
  let taskChanged = false;
  if (
    task.status === "running" &&
    task.executionTarget === "local_worker" &&
    job.taskLeaseMatches === true &&
    task.leaseToken === job.taskLeaseToken &&
    Number(task.attemptCount) === Number(job.taskAttemptNumber)
  ) {
    const taskUpdate = await client.query(
      `UPDATE app.agent_tasks
       SET status = 'timed-out',
           error_code = 'local_worker_job_cancelled',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           completed_at = now(),
           updated_at = now()
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid
         AND id = $4::uuid
         AND status = 'running'
         AND execution_target = 'local_worker'
         AND lease_owner = $7::text
         AND lease_token = $5::uuid
         AND attempt_count = $6
         AND lease_expires_at = $8::timestamptz
       RETURNING id`,
      [input.tenantId, input.workspaceId, job.orchestrationId, job.taskId, job.taskLeaseToken, job.taskAttemptNumber, workerId, job.leaseExpiresAt],
    );
    taskChanged = taskUpdate.rowCount === 1;
  } else if (task.status === "ready") {
    const taskUpdate = await client.query(
      `UPDATE app.agent_tasks
       SET status = 'queued',
           error_code = 'local_worker_job_cancelled',
           updated_at = now()
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid
         AND id = $4::uuid
         AND status = 'ready'
       RETURNING id`,
      [input.tenantId, input.workspaceId, job.orchestrationId, job.taskId],
    );
    taskChanged = taskUpdate.rowCount === 1;
  }
  if (taskChanged && ["queued", "running"].includes(String(orchestration.status))) {
    await refreshOrchestrationStatus(client, input.tenantId, input.workspaceId, String(orchestration.id ?? job.orchestrationId));
  }

  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details, occurred_at
     ) VALUES (
       $1::uuid, $2, $3::uuid, 'worker.job_cancelled', $4::jsonb, now()
     )`,
    [
      input.tenantId,
      input.actorSubject,
      input.workspaceId,
      JSON.stringify({
        jobId: input.jobId,
        previousStatus: job.status,
        workerId: workerId ?? null,
        attemptId: cancelledAttemptId,
        fencingToken: typeof job.fencingToken === "string" ? job.fencingToken : null,
      }),
    ],
  );
  return { kind: "cancelled" };
}


export type EnqueueLocalWorkerJobResult =
  | { kind: "queued"; jobId: string; status: "queued" }
  | { kind: "existing"; jobId: string; status: "queued" | "leased" | "passed" | "failed" | "blocked" | "cancelled" };

/**
 * Enqueues a fixed Node built-in test capability for an existing, user-authorized
 * orchestration task and an exact committed snapshot. The caller must already
 * have authenticated workspace write authority and established tenant RLS context.
 */
export async function enqueueLocalWorkerJob(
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
): Promise<EnqueueLocalWorkerJobResult> {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    !UUID_PATTERN.test(input.taskId) ||
    !UUID_PATTERN.test(input.snapshotId) ||
    !UUID_PATTERN.test(input.executionGrantId) ||
    typeof input.actorSubject !== "string" ||
    input.actorSubject.length < 1 ||
    input.actorSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.actorSubject) ||
    (input.maxAttempts !== undefined && (!Number.isSafeInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 10)) ||
    (input.maxRuntimeMs !== undefined && (!Number.isSafeInteger(input.maxRuntimeMs) || input.maxRuntimeMs < 5_000 || input.maxRuntimeMs > 60_000)) ||
    (input.priority !== undefined && (!Number.isSafeInteger(input.priority) || input.priority < -100 || input.priority > 100))
  ) {
    throw new Error("Worker job enqueue identity or execution bounds are invalid.");
  }

  const workspaceResult = await client.query(
    `SELECT status
     FROM app.workspaces
     WHERE tenant_id = $1::uuid AND id = $2::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId],
  );
  const workspaceState = workspaceResult.rows[0] as { status?: unknown } | undefined;
  if (workspaceState?.status !== "active") {
    throw new Error("The local worker workspace is unavailable or inactive.");
  }

  const taskResult = await client.query(
    `SELECT
       task.id::text AS "taskId",
       task.orchestration_id::text AS "orchestrationId",
       task.status,
       task.execution_target AS "executionTarget",
       task.objective,
       task.acceptance_criteria AS "acceptanceCriteria",
       task.idempotency_key AS "idempotencyKey"
     FROM app.agent_tasks AS task
     WHERE task.tenant_id = $1::uuid
       AND task.workspace_id = $2::uuid
       AND task.id = $3::uuid
       AND task.status IN ('queued', 'ready')
     FOR UPDATE OF task`,
    [input.tenantId, input.workspaceId, input.taskId],
  );
  const task = taskResult.rows[0] as Record<string, unknown> | undefined;
  if (!task) throw new Error("The authorized orchestration task is unavailable or not runnable.");
  if (
    typeof task.taskId !== "string" ||
    !UUID_PATTERN.test(task.taskId) ||
    typeof task.orchestrationId !== "string" ||
    !UUID_PATTERN.test(task.orchestrationId) ||
    task.executionTarget !== "local_worker" ||
    typeof task.objective !== "string" ||
    task.objective.length > 12_000 ||
    !Array.isArray(task.acceptanceCriteria) ||
    typeof task.idempotencyKey !== "string"
  ) {
    throw new Error("The orchestration task provenance is invalid.");
  }

  const snapshotResult = await client.query(
    `SELECT
       snapshot.id::text AS "snapshotId",
       snapshot.status,
       snapshot.workspace_revision::text AS "workspaceRevision",
       snapshot.source_commit AS "repositoryCommit",
       snapshot.archive_sha256 AS "snapshotSha256",
       snapshot.byte_count::text AS "snapshotBytes",
       snapshot.file_count AS "snapshotFiles",
       workspace.revision::text AS "currentWorkspaceRevision"
     FROM app.workspace_snapshots AS snapshot
     INNER JOIN app.workspaces AS workspace
       ON workspace.tenant_id = snapshot.tenant_id
      AND workspace.id = snapshot.workspace_id
     WHERE snapshot.tenant_id = $1::uuid
       AND snapshot.workspace_id = $2::uuid
       AND snapshot.id = $3::uuid
       AND workspace.status = 'active'
     FOR SHARE OF snapshot, workspace`,
    [input.tenantId, input.workspaceId, input.snapshotId],
  );
  const snapshot = snapshotResult.rows[0] as Record<string, unknown> | undefined;
  const workspaceRevision = Number(snapshot?.workspaceRevision);
  const currentWorkspaceRevision = Number(snapshot?.currentWorkspaceRevision);
  const snapshotBytes = Number(snapshot?.snapshotBytes);
  const snapshotFiles = Number(snapshot?.snapshotFiles);
  if (
    !snapshot ||
    snapshot.snapshotId !== input.snapshotId ||
    snapshot.status !== "committed" ||
    !Number.isSafeInteger(workspaceRevision) ||
    workspaceRevision < 0 ||
    workspaceRevision !== currentWorkspaceRevision ||
    !Number.isSafeInteger(snapshotBytes) ||
    snapshotBytes < 1 || snapshotBytes > 20_000_000 ||
    !Number.isSafeInteger(snapshotFiles) ||
    snapshotFiles < 1 || snapshotFiles > 400 ||
    typeof snapshot.snapshotSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(snapshot.snapshotSha256) ||
    !(snapshot.repositoryCommit === null ||
      (typeof snapshot.repositoryCommit === "string" && /^[0-9a-f]{40}$/.test(snapshot.repositoryCommit)))
  ) {
    throw new Error("The worker job requires an exact committed snapshot of the current workspace revision.");
  }

  const taskDigest = localWorkerExecutionTaskDigest({
    taskId: task.taskId as string,
    orchestrationId: task.orchestrationId as string,
    objective: task.objective as string,
    acceptanceCriteria: task.acceptanceCriteria,
    idempotencyKey: task.idempotencyKey as string,
    snapshotId: input.snapshotId,
    snapshotSha256: snapshot.snapshotSha256 as string,
    workspaceRevision,
  });

  // The task row lock serializes duplicate enqueue requests for this task.
  // Task row lock serializes dispatches. Only one active job may exist for
  // a task/snapshot/capability at a time; a later task retry may use a new
  // operator-approved grant after the previous job is terminal.
  const existingResult = await client.query(
    `SELECT id::text AS "jobId",
            status,
            execution_grant_id::text AS "grantId",
            snapshot_id::text AS "snapshotId",
            capability
     FROM app.local_worker_jobs
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND task_id = $3::uuid
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [input.tenantId, input.workspaceId, input.taskId],
  );
  const existing = existingResult.rows[0] as { jobId?: unknown; status?: unknown; grantId?: unknown; snapshotId?: unknown; capability?: unknown } | undefined;
  if (existing) {
    if (
      typeof existing.jobId !== "string" ||
      !UUID_PATTERN.test(existing.jobId) ||
      typeof existing.grantId !== "string" ||
      !["queued", "leased", "passed", "failed", "blocked", "cancelled"].includes(String(existing.status))
    ) {
      throw new Error("The existing worker job record is invalid.");
    }
    if (existing.grantId === input.executionGrantId) {
      if (existing.snapshotId !== input.snapshotId || existing.capability !== "node_builtin_tests") {
        throw new Error("The existing worker job does not match the execution grant's immutable snapshot and capability.");
      }
      return {
        kind: "existing",
        jobId: existing.jobId,
        status: existing.status as EnqueueLocalWorkerJobResult["status"],
      };
    }
    if (existing.status === "queued" || existing.status === "leased") {
      throw new Error("A different active worker job is already attached to this orchestration task.");
    }
    if (task.status !== "queued") {
      throw new Error("A terminal worker job cannot be replaced until the orchestration task is explicitly retried.");
    }
  }

  const grantResult = await client.query(
    `SELECT id::text AS "grantId"
     FROM app.local_worker_execution_grants
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND orchestration_id = $4::uuid
       AND task_id = $5::uuid
       AND snapshot_id = $6::uuid
       AND snapshot_sha256 = $7
       AND workspace_revision = $8::bigint
       AND capability = 'node_builtin_tests'
       AND task_digest = $9
       AND expires_at > now()
       AND consumed_at IS NULL
       AND revoked_at IS NULL
       AND granted_by_subject = $10
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, input.executionGrantId, task.orchestrationId, input.taskId, input.snapshotId, snapshot.snapshotSha256, workspaceRevision, taskDigest, input.actorSubject],
  );
  if (grantResult.rowCount !== 1) {
    // Task row locking normally serializes dispatches. Recheck the active
    // job after a grant wait so an exact replay remains idempotent.
    const concurrentExisting = await client.query(
      `SELECT id::text AS "jobId",
              status,
              execution_grant_id::text AS "grantId",
              snapshot_id::text AS "snapshotId",
              capability
       FROM app.local_worker_jobs
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND task_id = $3::uuid
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [input.tenantId, input.workspaceId, input.taskId],
    );
    const concurrent = concurrentExisting.rows[0] as { jobId?: unknown; status?: unknown; grantId?: unknown; snapshotId?: unknown; capability?: unknown } | undefined;
    if (concurrent?.grantId === input.executionGrantId &&
        concurrent.snapshotId === input.snapshotId &&
        concurrent.capability === "node_builtin_tests" &&
        typeof concurrent.jobId === "string" &&
        ["queued", "leased", "passed", "failed", "blocked", "cancelled"].includes(String(concurrent.status))) {
      return {
        kind: "existing",
        jobId: concurrent.jobId,
        status: concurrent.status as EnqueueLocalWorkerJobResult["status"],
      };
    }
    if (concurrent?.status === "queued" || concurrent?.status === "leased") {
      throw new Error("A different active worker job is already attached to this orchestration task.");
    }
    throw new Error("A current, unused task-specific execution grant is required.");
  }

  const consumedGrant = await client.query(
    `UPDATE app.local_worker_execution_grants
     SET consumed_at = now()
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
       AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
     RETURNING id`,
    [input.tenantId, input.workspaceId, input.executionGrantId],
  );
  if (consumedGrant.rowCount !== 1) {
    throw new Error("The task execution grant was already consumed or revoked.");
  }

  const jobId = randomUUID();
  const inserted = await client.query(
    `INSERT INTO app.local_worker_jobs (
       id, tenant_id, workspace_id, orchestration_id, task_id, snapshot_id, execution_grant_id,
       execution_grant_actor_subject, capability, task_digest, workspace_revision, repository_commit,
       snapshot_sha256, snapshot_bytes, snapshot_files, priority,
       max_attempts, max_runtime_ms
     ) VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid,
       $8, 'node_builtin_tests', $9, $10::bigint, $11, $12, $13, $14, $15, $16, $17
     )
     RETURNING id::text AS "jobId", status`,
    [
      jobId, input.tenantId, input.workspaceId, task.orchestrationId, input.taskId, input.snapshotId, input.executionGrantId,
      input.actorSubject, taskDigest, workspaceRevision, snapshot.repositoryCommit, snapshot.snapshotSha256,
      snapshotBytes, snapshotFiles, input.priority ?? 0, input.maxAttempts ?? 2, input.maxRuntimeMs ?? 60_000,
    ],
  );
  const created = inserted.rows[0] as { jobId?: unknown; status?: unknown } | undefined;
  if (inserted.rowCount !== 1 || created?.jobId !== jobId || created.status !== "queued") {
    throw new Error("The local worker job could not be durably queued.");
  }

  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details, occurred_at
     ) VALUES (
       $1::uuid, $2, $3::uuid, 'worker.job_queued', $4::jsonb, now()
     )`,
    [
      input.tenantId,
      input.actorSubject,
      input.workspaceId,
      JSON.stringify({
        jobId,
        executionGrantId: input.executionGrantId,
        orchestrationId: task.orchestrationId,
        taskId: input.taskId,
        snapshotId: input.snapshotId,
        capability: "node_builtin_tests",
        taskDigest,
      }),
    ],
  );

  return { kind: "queued", jobId, status: "queued" };
}
