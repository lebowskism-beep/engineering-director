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
}

export function localWorkerExecutionTaskDigest(task: LocalWorkerExecutionTask): string {
  return createHash("sha256").update(JSON.stringify({
    taskId: task.taskId,
    orchestrationId: task.orchestrationId,
    objective: task.objective,
    acceptanceCriteria: task.acceptanceCriteria,
    idempotencyKey: task.idempotencyKey,
    capability: "node_builtin_tests",
  }), "utf8").digest("hex");
}

export async function grantLocalWorkerTaskExecution(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    taskId: string;
    actorSubject: string;
    expiresInMs?: number;
  },
): Promise<{ grantId: string; taskDigest: string; expiresAt: number }> {
  if (!isValidTenantId(input.tenantId) || !isValidTenantId(input.workspaceId) ||
      !UUID_PATTERN.test(input.taskId) || typeof input.actorSubject !== "string" ||
      input.actorSubject.length < 1 || input.actorSubject.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(input.actorSubject) ||
      (input.expiresInMs !== undefined && (!Number.isSafeInteger(input.expiresInMs) || input.expiresInMs < 60_000 || input.expiresInMs > 3_600_000))) {
    throw new Error("Task execution grant identity or expiry is invalid.");
  }

  const taskResult = await client.query(
    `SELECT id::text AS "taskId", orchestration_id::text AS "orchestrationId",
            objective, acceptance_criteria AS "acceptanceCriteria",
            idempotency_key AS "idempotencyKey", status
     FROM app.agent_tasks
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
       AND status IN ('queued', 'ready')
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, input.taskId],
  );
  const task = taskResult.rows[0] as Record<string, unknown> | undefined;
  if (!task || typeof task.taskId !== "string" || typeof task.orchestrationId !== "string" ||
      typeof task.objective !== "string" || !Array.isArray(task.acceptanceCriteria) ||
      typeof task.idempotencyKey !== "string") {
    throw new Error("The task is unavailable for explicit local execution approval.");
  }

  const taskDigest = localWorkerExecutionTaskDigest({
    taskId: task.taskId,
    orchestrationId: task.orchestrationId,
    objective: task.objective,
    acceptanceCriteria: task.acceptanceCriteria,
    idempotencyKey: task.idempotencyKey,
  });
  const grantId = randomUUID();
  const expiresAt = Date.now() + (input.expiresInMs ?? 900_000);
  const inserted = await client.query(
    `INSERT INTO app.local_worker_execution_grants (
       id, tenant_id, workspace_id, orchestration_id, task_id, capability,
       task_digest, granted_by_subject, expires_at
     ) VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'node_builtin_tests',
       $6, $7, to_timestamp($8::double precision / 1000)
     )
     RETURNING id::text AS "grantId"`,
    [grantId, input.tenantId, input.workspaceId, task.orchestrationId, task.taskId, taskDigest, input.actorSubject, expiresAt],
  );
  if (inserted.rowCount !== 1 || (inserted.rows[0] as { grantId?: unknown } | undefined)?.grantId !== grantId) {
    throw new Error("The task execution grant could not be durably recorded.");
  }
  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details, occurred_at
     ) VALUES ($1::uuid, $2, $3::uuid, 'worker.task_execution_granted',
       $4::jsonb, now())`,
    [input.tenantId, input.actorSubject, input.workspaceId, JSON.stringify({
      grantId, taskId: task.taskId, orchestrationId: task.orchestrationId,
      capability: "node_builtin_tests", taskDigest, expiresAt,
    })],
  );
  return { grantId, taskDigest, expiresAt };
}
