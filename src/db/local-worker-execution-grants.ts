import { createHash, randomUUID } from "node:crypto";
import type { DatabaseTransactionClient } from "./transaction.js";
import { isValidTenantId } from "./tenant-memberships.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface LocalWorkerExecutionTask {
  taskId: string;
  orchestrationId: string;
  objective: string;
  acceptanceCriteria: unknown[];
  idempotencyKey: string;
  snapshotId: string;
  snapshotSha256: string;
  workspaceRevision: number;
}

export function localWorkerExecutionTaskDigest(task: LocalWorkerExecutionTask): string {
  return createHash("sha256").update(JSON.stringify({
    taskId: task.taskId,
    orchestrationId: task.orchestrationId,
    objective: task.objective,
    acceptanceCriteria: task.acceptanceCriteria,
    idempotencyKey: task.idempotencyKey,
    capability: "node_builtin_tests",
    snapshotId: task.snapshotId,
    snapshotSha256: task.snapshotSha256,
    workspaceRevision: task.workspaceRevision,
  }), "utf8").digest("hex");
}

export async function grantLocalWorkerTaskExecution(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    taskId: string;
    snapshotId: string;
    actorSubject: string;
    expiresInMs?: number;
  },
): Promise<{ grantId: string; taskDigest: string; expiresAt: number; snapshotId: string; snapshotSha256: string; workspaceRevision: number }> {
  if (!isValidTenantId(input.tenantId) || !isValidTenantId(input.workspaceId) ||
      !UUID_PATTERN.test(input.taskId) || !UUID_PATTERN.test(input.snapshotId) || typeof input.actorSubject !== "string" ||
      input.actorSubject.length < 1 || input.actorSubject.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(input.actorSubject) ||
      (input.expiresInMs !== undefined && (!Number.isSafeInteger(input.expiresInMs) || input.expiresInMs < 60_000 || input.expiresInMs > 3_600_000))) {
    throw new Error("Task execution grant identity or expiry is invalid.");
  }

  // Discover the immutable parent ID without locking, then acquire locks in
  // orchestration -> workspace -> task order. Every state-changing task path
  // uses the same orchestration-first hierarchy.
  const taskIdentity = await client.query(
    `SELECT orchestration_id::text AS "orchestrationId"
     FROM app.agent_tasks
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid`,
    [input.tenantId, input.workspaceId, input.taskId],
  );
  const discovered = taskIdentity.rows[0] as { orchestrationId?: unknown } | undefined;
  if (typeof discovered?.orchestrationId !== "string" || !UUID_PATTERN.test(discovered.orchestrationId)) {
    throw new Error("The task is unavailable for explicit local execution approval.");
  }

  const orchestrationResult = await client.query(
    `SELECT status
     FROM app.agent_orchestrations
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, discovered.orchestrationId],
  );
  const orchestrationState = orchestrationResult.rows[0] as { status?: unknown } | undefined;
  if (!["queued", "running"].includes(String(orchestrationState?.status))) {
    throw new Error("The orchestration is unavailable for local execution approval.");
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
    throw new Error("The workspace is unavailable for local execution approval.");
  }

  const taskResult = await client.query(
    `SELECT task.id::text AS "taskId",
            task.orchestration_id::text AS "orchestrationId",
            task.objective,
            task.acceptance_criteria AS "acceptanceCriteria",
            task.idempotency_key AS "idempotencyKey",
            task.status,
            task.execution_target AS "executionTarget"
     FROM app.agent_tasks AS task
     WHERE task.tenant_id = $1::uuid AND task.workspace_id = $2::uuid
       AND task.id = $3::uuid AND task.orchestration_id = $4::uuid
       AND task.status IN ('queued', 'ready')
       AND task.execution_target = 'local_worker'
     FOR UPDATE OF task`,
    [input.tenantId, input.workspaceId, input.taskId, discovered.orchestrationId],
  );
  const task = taskResult.rows[0] as Record<string, unknown> | undefined;
  if (!task || typeof task.taskId !== "string" || typeof task.orchestrationId !== "string" ||
      typeof task.objective !== "string" || !Array.isArray(task.acceptanceCriteria) ||
      typeof task.idempotencyKey !== "string") {
    throw new Error("The task is unavailable for explicit local execution approval.");
  }

  const activeJob = await client.query(
    `SELECT id
     FROM app.local_worker_jobs
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND task_id = $3::uuid
       AND status IN ('queued', 'leased')
     LIMIT 1`,
    [input.tenantId, input.workspaceId, input.taskId],
  );
  if (activeJob.rows.length > 0) {
    throw new Error("The orchestration task already has an active local worker job.");
  }

  const snapshotResult = await client.query(
    `SELECT snapshot.id::text AS "snapshotId", snapshot.status,
            snapshot.workspace_revision::text AS "workspaceRevision",
            snapshot.archive_sha256 AS "snapshotSha256",
            snapshot.byte_count::text AS "snapshotBytes",
            snapshot.file_count AS "snapshotFiles",
            workspace.revision::text AS "currentWorkspaceRevision"
     FROM app.workspace_snapshots AS snapshot
     INNER JOIN app.workspaces AS workspace
       ON workspace.tenant_id = snapshot.tenant_id AND workspace.id = snapshot.workspace_id
     WHERE snapshot.tenant_id = $1::uuid AND snapshot.workspace_id = $2::uuid
       AND snapshot.id = $3::uuid AND workspace.status = 'active'
     FOR SHARE OF snapshot, workspace`,
    [input.tenantId, input.workspaceId, input.snapshotId],
  );
  const snapshot = snapshotResult.rows[0] as Record<string, unknown> | undefined;
  const workspaceRevision = Number(snapshot?.workspaceRevision);
  const currentWorkspaceRevision = Number(snapshot?.currentWorkspaceRevision);
  const snapshotBytes = Number(snapshot?.snapshotBytes);
  const snapshotFiles = Number(snapshot?.snapshotFiles);
  if (
    !snapshot || snapshot.snapshotId !== input.snapshotId || snapshot.status !== "committed" ||
    !Number.isSafeInteger(workspaceRevision) || workspaceRevision < 0 ||
    workspaceRevision !== currentWorkspaceRevision ||
    !Number.isSafeInteger(snapshotBytes) || snapshotBytes < 1 || snapshotBytes > 20_000_000 ||
    !Number.isSafeInteger(snapshotFiles) || snapshotFiles < 1 || snapshotFiles > 400 ||
    typeof snapshot.snapshotSha256 !== "string" || !/^[0-9a-f]{64}$/.test(snapshot.snapshotSha256)
  ) {
    throw new Error("The exact committed snapshot is unavailable for local execution approval.");
  }

  const taskDigest = localWorkerExecutionTaskDigest({
    taskId: task.taskId,
    orchestrationId: task.orchestrationId,
    objective: task.objective,
    acceptanceCriteria: task.acceptanceCriteria,
    idempotencyKey: task.idempotencyKey,
    snapshotId: input.snapshotId,
    snapshotSha256: snapshot.snapshotSha256 as string,
    workspaceRevision,
  });
  const grantId = randomUUID();
  const expiresInMs = input.expiresInMs ?? 900_000;
  const inserted = await client.query(
    `INSERT INTO app.local_worker_execution_grants (
       id, tenant_id, workspace_id, orchestration_id, task_id,
       snapshot_id, snapshot_sha256, workspace_revision, capability,
       task_digest, granted_by_subject, expires_at
     ) VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
       $6::uuid, $7, $8::bigint, 'node_builtin_tests',
       $9, $10, now() + ($11::integer * interval '1 millisecond')
     )
     RETURNING id::text AS "grantId",
               floor(extract(epoch FROM expires_at) * 1000)::bigint AS "expiresAt"`,
    [grantId, input.tenantId, input.workspaceId, task.orchestrationId, task.taskId, input.snapshotId, snapshot.snapshotSha256, workspaceRevision, taskDigest, input.actorSubject, expiresInMs],
  );
  const insertedGrant = inserted.rows[0] as { grantId?: unknown; expiresAt?: unknown } | undefined;
  const expiresAt = Number(insertedGrant?.expiresAt);
  if (inserted.rowCount !== 1 || insertedGrant?.grantId !== grantId || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
    throw new Error("The task execution grant could not be durably recorded.");
  }
  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details, occurred_at
     ) VALUES ($1::uuid, $2, $3::uuid, 'worker.task_execution_granted',
       $4::jsonb, now())`,
    [input.tenantId, input.actorSubject, input.workspaceId, JSON.stringify({
      grantId, taskId: task.taskId, orchestrationId: task.orchestrationId,
      snapshotId: input.snapshotId, snapshotSha256: snapshot.snapshotSha256,
      workspaceRevision, capability: "node_builtin_tests", taskDigest, expiresAt,
    })],
  );
  return { grantId, taskDigest, expiresAt, snapshotId: input.snapshotId, snapshotSha256: snapshot.snapshotSha256 as string, workspaceRevision };
}

export async function revokeLocalWorkerTaskExecution(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    grantId: string;
    actorSubject: string;
  },
): Promise<boolean> {
  if (!isValidTenantId(input.tenantId) || !isValidTenantId(input.workspaceId) ||
      !UUID_PATTERN.test(input.grantId) || typeof input.actorSubject !== "string" ||
      input.actorSubject.length < 1 || input.actorSubject.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(input.actorSubject)) {
    throw new Error("Task execution grant revocation identity is invalid.");
  }
  const revoked = await client.query(
    `UPDATE app.local_worker_execution_grants
     SET revoked_at = now()
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
       AND granted_by_subject = $4
       AND consumed_at IS NULL AND revoked_at IS NULL
       AND expires_at > now()
     RETURNING task_id::text AS "taskId", orchestration_id::text AS "orchestrationId",
               snapshot_id::text AS "snapshotId", snapshot_sha256 AS "snapshotSha256",
               workspace_revision AS "workspaceRevision", capability, task_digest AS "taskDigest"`,
    [input.tenantId, input.workspaceId, input.grantId, input.actorSubject],
  );
  if (revoked.rowCount !== 1) return false;
  const row = revoked.rows[0] as Record<string, unknown>;
  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details, occurred_at
     ) VALUES ($1::uuid, $2, $3::uuid, 'worker.task_execution_grant_revoked',
       $4::jsonb, now())`,
    [input.tenantId, input.actorSubject, input.workspaceId, JSON.stringify({
      grantId: input.grantId, taskId: row.taskId,
      orchestrationId: row.orchestrationId, snapshotId: row.snapshotId,
      snapshotSha256: row.snapshotSha256, workspaceRevision: row.workspaceRevision,
      capability: row.capability, taskDigest: row.taskDigest,
    })],
  );
  return true;
}
