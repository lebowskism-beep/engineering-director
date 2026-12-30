import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import { createDurableOrchestrationStore } from "./durable-orchestration-store.js";
import type { OrchestrationTask } from "./task-graph.js";

const connectionString = process.env.TEST_DATABASE_URL;
const integration = describe.skipIf(!connectionString);

integration("durable orchestration PostgreSQL integration", () => {
  const pool = new Pool({ connectionString, max: 4 });
  const tenantId = randomUUID();
  const workspaceId = randomUUID();
  const orchestrationId = randomUUID();
  // Task creation shares one transaction timestamp, so claim ordering falls
  // through to UUID. Keep the root task first and the independent lease task
  // last to make this integration scenario deterministic.
  const [rootTaskId, childTaskId, leaseTaskId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ].sort();
  const userSubject = `orchestration-integration-${randomUUID()}`;

  const withTransaction = async <T>(
    work: (client: DatabaseTransactionClient) => Promise<T>,
  ): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const value = await work(client as unknown as DatabaseTransactionClient);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };

  const store = createDurableOrchestrationStore(withTransaction);

  beforeAll(async () => {
    await pool.query(
      "INSERT INTO app.tenants (id, name) VALUES ($1::uuid, $2)",
      [tenantId, "Orchestration integration test"],
    );
    await pool.query(
      "INSERT INTO app.tenant_memberships (tenant_id, user_subject, role) VALUES ($1::uuid, $2, 'owner')",
      [tenantId, userSubject],
    );
    await pool.query(
      "INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url) VALUES ($1::uuid, $2::uuid, $3, $4)",
      [workspaceId, tenantId, userSubject, "https://github.com/example/orchestration-integration"],
    );
  });

  afterAll(async () => {
    await pool.query(
      "ALTER TABLE app.agent_task_activity_events DISABLE TRIGGER agent_task_activity_events_reject_row_mutation",
    );
    await pool.query(
      "ALTER TABLE app.agent_orchestration_activity_events DISABLE TRIGGER agent_orchestration_activity_events_reject_row_mutation",
    );
    await pool.query(
      "ALTER TABLE app.agent_orchestration_activity_events DISABLE TRIGGER agent_orchestration_activity_events_reject_truncate",
    );
    try {
      await pool.query("DELETE FROM app.agent_orchestration_activity_events WHERE tenant_id = $1::uuid", [tenantId]);
      await pool.query("DELETE FROM app.agent_task_activity_events WHERE tenant_id = $1::uuid", [tenantId]);
      await pool.query("DELETE FROM app.agent_task_dependencies WHERE tenant_id = $1::uuid", [tenantId]);
      await pool.query("DELETE FROM app.agent_tasks WHERE tenant_id = $1::uuid", [tenantId]);
      await pool.query("DELETE FROM app.agent_orchestrations WHERE tenant_id = $1::uuid", [tenantId]);
      await pool.query("DELETE FROM app.workspaces WHERE tenant_id = $1::uuid", [tenantId]);
      await pool.query("DELETE FROM app.tenant_memberships WHERE tenant_id = $1::uuid", [tenantId]);
      await pool.query("DELETE FROM app.tenants WHERE id = $1::uuid", [tenantId]);
    } finally {
      await pool.query(
        "ALTER TABLE app.agent_orchestration_activity_events ENABLE ALWAYS TRIGGER agent_orchestration_activity_events_reject_row_mutation",
      );
      await pool.query(
        "ALTER TABLE app.agent_orchestration_activity_events ENABLE ALWAYS TRIGGER agent_orchestration_activity_events_reject_truncate",
      );
      await pool.query(
        "ALTER TABLE app.agent_task_activity_events ENABLE ALWAYS TRIGGER agent_task_activity_events_reject_row_mutation",
      );
      await pool.end();
    }
  });

  it("executes dependency blocking and lease fencing against real PostgreSQL", async () => {
    const task = (
      id: string,
      objective: string,
      dependencies: string[],
      maxAttempts: number,
    ): OrchestrationTask => ({
      id,
      orchestrationId,
      tenantId,
      projectId: workspaceId,
      role: "researcher",
      objective,
      acceptanceCriteria: ["Persist a verified result"],
      dependencies,
      status: "queued",
      attemptCount: 0,
      maxAttempts,
      retryable: false,
      idempotencyKey: `integration-${id}`,
      modelPolicy: {
        requiredCapabilities: ["text"],
        billingClass: "free-only",
        privacyClass: "project-confidential",
      },
    });

    await store.create({
      id: orchestrationId,
      tenantId,
      workspaceId,
      userSubject,
      maxConcurrency: 1,
      planVersion: "postgres-integration-v1",
      tasks: [
        task(rootTaskId, "Root task", [], 1),
        task(childTaskId, "Dependent task", [rootTaskId], 2),
        { ...task(leaseTaskId, "Lease fencing task", [], 2), retryable: true },
      ],
    });

    const initialActivity = await pool.query(
      `SELECT task_id::text AS task_id, event_type, to_status
       FROM app.agent_task_activity_events
       WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid
       ORDER BY id`,
      [tenantId, workspaceId, orchestrationId],
    );
    expect(initialActivity.rows).toHaveLength(3);
    expect(initialActivity.rows.every((event) =>
      event.event_type === "task.created" && event.to_status === "queued"
    )).toBe(true);

    const claimed = await store.claimReadyTasks({
      orchestrationId, tenantId, workspaceId, userSubject,
      workerId: "integration-worker", limit: 1, leaseDurationMs: 60_000,
    });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ id: rootTaskId, status: "running", attemptCount: 1 });
    const leaseToken = claimed[0]?.lease?.token;
    expect(leaseToken).toMatch(/^[0-9a-f-]{36}$/i);
    if (!leaseToken) throw new Error("PostgreSQL claim did not return a lease token.");

    const failed = await store.transitionTask({
      taskId: rootTaskId, orchestrationId, tenantId, workspaceId, userSubject,
      expectedStatus: "running", nextStatus: "failed", leaseToken,
      errorCode: "integration_failure",
    });
    expect(failed?.status).toBe("failed");

    // A stale worker must not transition the task after its lease was cleared.
    await expect(store.transitionTask({
      taskId: rootTaskId, orchestrationId, tenantId, workspaceId, userSubject,
      expectedStatus: "running", nextStatus: "succeeded", leaseToken,
    })).resolves.toBeNull();

    // The real recursive CTE must block the dependent task after its prerequisite
    // has permanently failed. The independent lease task remains eligible and is
    // claimed here so the same assertion also checks dependency filtering.
    const firstLeaseAttempt = await store.claimReadyTasks({
      orchestrationId, tenantId, workspaceId, userSubject,
      workerId: "lease-worker-1", limit: 1, leaseDurationMs: 60_000,
    });
    expect(firstLeaseAttempt).toHaveLength(1);
    expect(firstLeaseAttempt[0]?.id).toBe(leaseTaskId);
    const staleLeaseToken = firstLeaseAttempt[0]?.lease?.token;
    expect(staleLeaseToken).toMatch(/^[0-9a-f-]{36}$/i);
    if (!staleLeaseToken) throw new Error("First lease attempt did not return a token.");

    const timedOut = await store.transitionTask({
      taskId: leaseTaskId, orchestrationId, tenantId, workspaceId, userSubject,
      expectedStatus: "running", nextStatus: "timed-out", leaseToken: staleLeaseToken,
      errorCode: "integration_lease_timeout",
    });
    expect(timedOut?.status).toBe("timed-out");
    await expect(store.retryTask({
      taskId: leaseTaskId, orchestrationId, tenantId, workspaceId, userSubject,
    })).resolves.toMatchObject({ status: "queued", attemptCount: 1 });

    const secondLeaseAttempt = await store.claimReadyTasks({
      orchestrationId, tenantId, workspaceId, userSubject,
      workerId: "lease-worker-2", limit: 1, leaseDurationMs: 60_000,
    });
    expect(secondLeaseAttempt).toHaveLength(1);
    expect(secondLeaseAttempt[0]).toMatchObject({ id: leaseTaskId, status: "running", attemptCount: 2 });
    const currentLeaseToken = secondLeaseAttempt[0]?.lease?.token;
    expect(currentLeaseToken).toMatch(/^[0-9a-f-]{36}$/i);
    if (!currentLeaseToken) throw new Error("Second lease attempt did not return a token.");
    expect(currentLeaseToken).not.toBe(staleLeaseToken);

    await expect(store.transitionTask({
      taskId: leaseTaskId, orchestrationId, tenantId, workspaceId, userSubject,
      expectedStatus: "running", nextStatus: "succeeded", leaseToken: staleLeaseToken,
    })).resolves.toBeNull();

    await expect(store.transitionTask({
      taskId: leaseTaskId, orchestrationId, tenantId, workspaceId, userSubject,
      expectedStatus: "running", nextStatus: "succeeded", leaseToken: currentLeaseToken,
    })).resolves.toMatchObject({ status: "succeeded", attemptCount: 2 });

    const rows = await pool.query(
      `SELECT id::text AS id, status, error_code
       FROM app.agent_tasks
       WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid
       ORDER BY id`,
      [tenantId, workspaceId, orchestrationId],
    );
    const byId = new Map(rows.rows.map((row) => [row.id as string, row]));
    expect(byId.get(rootTaskId)).toMatchObject({ status: "failed", error_code: "integration_failure" });
    expect(byId.get(childTaskId)).toMatchObject({ status: "blocked", error_code: "dependency_failed" });

    const leaseActivity = await pool.query(
      `SELECT id::text AS id, from_status, to_status, event_type, actor_kind, actor_ref, summary, details
       FROM app.agent_task_activity_events AS activity
       WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid AND task_id = $4::uuid
       ORDER BY activity.id`,
      [tenantId, workspaceId, orchestrationId, leaseTaskId],
    );
    expect(leaseActivity.rows.map((event) => event.to_status)).toEqual([
      "queued", "ready", "running", "timed-out", "queued", "ready", "running", "succeeded",
    ]);
    expect(leaseActivity.rows[0]).toMatchObject({
      event_type: "task.created", actor_kind: "system",
    });
    expect(leaseActivity.rows[1]).toMatchObject({
      event_type: "task.status_changed", actor_kind: "system",
      from_status: "queued", to_status: "ready",
    });
    expect(leaseActivity.rows[2]).toMatchObject({
      event_type: "task.status_changed", actor_kind: "system", actor_ref: null,
      from_status: "ready", to_status: "running",
    });
    expect(leaseActivity.rows[3]).toMatchObject({
      from_status: "running", to_status: "timed-out",
    });
    expect(leaseActivity.rows[7]).toMatchObject({
      from_status: "running", to_status: "succeeded", actor_kind: "system", actor_ref: null,
    });
    expect(leaseActivity.rows.every((event) =>
      event.actor_kind === "system" && event.actor_ref === null
    )).toBe(true);
    expect(leaseActivity.rows.every((event) =>
      typeof event.summary === "string" &&
      typeof event.details === "object" &&
      !("objective" in (event.details as Record<string, unknown>))
    )).toBe(true);

    const firstActivityId = String(leaseActivity.rows[0]?.id);
    await expect(pool.query(
      "UPDATE app.agent_task_activity_events SET summary = 'tampered' WHERE id = $1::bigint",
      [firstActivityId],
    )).rejects.toMatchObject({ code: "55000" });
    await expect(pool.query(
      "DELETE FROM app.agent_task_activity_events WHERE id = $1::bigint",
      [firstActivityId],
    )).rejects.toMatchObject({ code: "55000" });
    await expect(pool.query(
      "TRUNCATE app.agent_task_activity_events",
    )).rejects.toMatchObject({ code: "55000" });

    const preservedActivity = await pool.query(
      `SELECT count(*)::int AS count
       FROM app.agent_task_activity_events
       WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid AND task_id = $4::uuid`,
      [tenantId, workspaceId, orchestrationId, leaseTaskId],
    );
    expect(preservedActivity.rows[0]?.count).toBe(8);


  });

  it("keeps local-worker tasks queued when the generic provider scheduler claims work", async () => {
    const runId = randomUUID();
    const providerTaskId = randomUUID();
    const localTaskId = randomUUID();
    const makeTask = (id: string, executionTarget: "provider" | "local_worker"): OrchestrationTask => ({
      id,
      orchestrationId: runId,
      tenantId,
      projectId: workspaceId,
      role: "test-engineer",
      objective: `Execute the ${executionTarget} lane acceptance task`,
      acceptanceCriteria: ["The selected executor matches the persisted execution target"],
      dependencies: [],
      status: "queued",
      attemptCount: 0,
      maxAttempts: 2,
      retryable: true,
      idempotencyKey: `execution-lane-${id}`,
      modelPolicy: {
        requiredCapabilities: ["text"],
        billingClass: "free-only",
        privacyClass: "project-confidential",
      },
      executionTarget,
    });

    await store.create({
      id: runId,
      tenantId,
      workspaceId,
      userSubject,
      maxConcurrency: 2,
      planVersion: "execution-target-provider-isolation-v1",
      tasks: [
        makeTask(providerTaskId, "provider"),
        makeTask(localTaskId, "local_worker"),
      ],
    });

    const claimed = await store.claimReadyTasks({
      orchestrationId: runId,
      tenantId,
      workspaceId,
      userSubject,
      workerId: "generic-provider-scheduler",
      limit: 2,
    });
    expect(claimed.map((task) => task.id)).toEqual([providerTaskId]);
    expect(claimed[0]?.executionTarget).toBe("provider");

    const persisted = await pool.query(
      `SELECT id::text AS id, status, execution_target AS "executionTarget"
       FROM app.agent_tasks
       WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
         AND orchestration_id = $3::uuid
       ORDER BY id`,
      [tenantId, workspaceId, runId],
    );
    const local = persisted.rows.find((row) => row.id === localTaskId);
    const provider = persisted.rows.find((row) => row.id === providerTaskId);
    expect(provider).toMatchObject({ status: "running", executionTarget: "provider" });
    expect(local).toMatchObject({ status: "queued", executionTarget: "local_worker" });
  });

  it("serializes expired-lease recovery and cancellation without task/orchestration lock inversion", async () => {
    const raceOrchestrationId = randomUUID();
    const raceTaskId = randomUUID();
    await store.create({
      id: raceOrchestrationId,
      tenantId,
      workspaceId,
      userSubject,
      maxConcurrency: 1,
      planVersion: "postgres-lock-order-race-v1",
      tasks: [{
        id: raceTaskId,
        orchestrationId: raceOrchestrationId,
        tenantId,
        projectId: workspaceId,
        role: "test-engineer",
        objective: "Exercise orchestration-first lock ordering",
        acceptanceCriteria: ["Exactly one terminal task state is durable"],
        dependencies: [],
        status: "queued",
        attemptCount: 0,
        maxAttempts: 2,
        retryable: true,
        idempotencyKey: `lock-order-${raceTaskId}`,
        modelPolicy: {
          requiredCapabilities: ["text"],
          billingClass: "free-only",
          privacyClass: "project-confidential",
        },
      }],
    });

    const claimed = await store.claimReadyTasks({
      orchestrationId: raceOrchestrationId,
      tenantId,
      workspaceId,
      userSubject,
      workerId: "lock-order-race-worker",
      limit: 1,
      leaseDurationMs: 1_000,
    });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.id).toBe(raceTaskId);
    await new Promise((resolve) => setTimeout(resolve, 1_100));

    const boundedTransaction = async <T>(
      work: (client: DatabaseTransactionClient) => Promise<T>,
    ): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await client.query("SET LOCAL lock_timeout = '3s'");
        const value = await work(client as unknown as DatabaseTransactionClient);
        await client.query("COMMIT");
        return value;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    };
    const boundedStore = createDurableOrchestrationStore(boundedTransaction);
    const outcomes = await Promise.allSettled([
      boundedStore.recoverExpiredTaskLeases({
        orchestrationId: raceOrchestrationId,
        tenantId,
        workspaceId,
        userSubject,
        limit: 10,
      }),
      boundedStore.cancelProjectRun({
        orchestrationId: raceOrchestrationId,
        tenantId,
        workspaceId,
        userSubject,
      }),
    ]);
    expect(outcomes.every((outcome) => outcome.status === "fulfilled")).toBe(true);

    const finalState = await pool.query(
      `SELECT orchestration.status AS "orchestrationStatus",
              task.status AS "taskStatus",
              task.lease_token AS "leaseToken",
              task.lease_expires_at AS "leaseExpiresAt"
       FROM app.agent_orchestrations AS orchestration
       INNER JOIN app.agent_tasks AS task
         ON task.tenant_id = orchestration.tenant_id
        AND task.workspace_id = orchestration.workspace_id
        AND task.orchestration_id = orchestration.id
       WHERE orchestration.tenant_id = $1::uuid
         AND orchestration.workspace_id = $2::uuid
         AND orchestration.id = $3::uuid
         AND task.id = $4::uuid`,
      [tenantId, workspaceId, raceOrchestrationId, raceTaskId],
    );
    expect(finalState.rows).toHaveLength(1);
    expect(["cancelled", "timed-out"]).toContain(finalState.rows[0]?.taskStatus);
    expect(finalState.rows[0]?.leaseToken).toBeNull();
    expect(finalState.rows[0]?.leaseExpiresAt).toBeNull();
    if (finalState.rows[0]?.orchestrationStatus === "cancelled") {
      expect(finalState.rows[0]?.taskStatus).toBe("cancelled");
    }
  });
});
