import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { cancelLocalWorkerJob, claimLocalWorkerJob, recoverExpiredLocalWorkerJobs, renewLocalWorkerJobLease, revokeLocalWorker, submitLocalWorkerJobResult } from "./local-worker-jobs.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);

integration("local worker revocation PostgreSQL integration", () => {
  it("commits the full multi-job revocation atomically and rolls back cleanly", async () => {
    const pool = new Pool({ connectionString: databaseUrl, max: 2 });
    const client = await pool.connect();
    const tenantId = randomUUID();
    const workspaceId = randomUUID();
    const orchestrationId = randomUUID();
    const workerId = randomUUID();
    const actorSubject = "revocation-integration-" + randomUUID();
    const taskIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const snapshotIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const operationIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const grantIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const jobIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const attemptIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const leaseTokens = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const digests = ["a".repeat(64), "b".repeat(64), "e".repeat(64), "1".repeat(64)];
    const snapshotHashes = ["c".repeat(64), "d".repeat(64), "f".repeat(64), "2".repeat(64)];
    const leaseExpiries = [new Date(Date.now() + 40_000), new Date(Date.now() + 40_000), new Date(Date.now() + 8_000), new Date(Date.now() + 40_000)];
    const adapter = {
      query: (sql: string, values?: unknown[]) => client.query(sql, values),
      release: () => undefined,
    } as unknown as DatabaseTransactionClient;

    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE ed_table_owner");
      await client.query(
        "INSERT INTO app.tenants (id,name,status) VALUES ($1,$2,'active')",
        [tenantId, "Local worker revocation integration"],
      );
      await client.query(
        "INSERT INTO app.tenant_memberships (tenant_id,user_subject,role,status) VALUES ($1,$2,'owner','active')",
        [tenantId, actorSubject],
      );
      await client.query(
        "INSERT INTO app.workspaces (id,tenant_id,created_by_subject,repository_url,status) VALUES ($1,$2,$3,$4,'active')",
        [workspaceId, tenantId, actorSubject, "https://example.invalid/axiom-revocation.git"],
      );
      await client.query(
        "INSERT INTO app.agent_orchestrations (id,tenant_id,workspace_id,requested_by_subject,status,plan_version) VALUES ($1,$2,$3,$4,'running','revocation-integration-v1')",
        [orchestrationId, tenantId, workspaceId, actorSubject],
      );
      await client.query(
        "INSERT INTO app.local_workers (id,tenant_id,workspace_id,paired_by_subject,label,key_id,public_key_pem,capabilities,status) VALUES ($1,$2,$3,$4,'Revocation integration worker',$5,$6,ARRAY['node_builtin_tests'],'active')",
        [workerId, tenantId, workspaceId, actorSubject, "revocation-" + randomUUID(), "-----BEGIN PUBLIC KEY-----" + "A".repeat(110) + "-----END PUBLIC KEY-----"],
      );

      for (let i = 0; i < 4; i += 1) {
        await client.query(
          "INSERT INTO app.agent_tasks (id,tenant_id,workspace_id,orchestration_id,role,objective,acceptance_criteria,status,idempotency_key,model_policy,execution_target,max_attempts) " +
          "VALUES ($1,$2,$3,$4,'test-engineer',$5,'[\"all bounded checks pass\"]'::jsonb,'ready',$6,'{}'::jsonb,'local_worker',3)",
          [taskIds[i], tenantId, workspaceId, orchestrationId, "Revoke integration task " + i, "revocation-task-" + i + "-" + randomUUID()],
        );
        await client.query(
          "INSERT INTO app.operations (id,tenant_id,workspace_id,initiated_by_subject,operation_key,payload_hash,kind,status,started_at,completed_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,'workspace_snapshot','succeeded',now(),now())",
          [operationIds[i], tenantId, workspaceId, actorSubject, "revocation-snapshot-" + i + "-" + randomUUID(), digests[i]],
        );
        await client.query(
          "INSERT INTO app.workspace_snapshots (id,tenant_id,workspace_id,operation_id,created_by_subject,workspace_revision,source_commit,bucket_name,object_key,archive_sha256,manifest_sha256,byte_count,file_count,status,committed_at) " +
          "VALUES ($1,$2,$3,$4,$5,0,NULL,'test-bucket',$6,$7,$8,128,1,'committed',now())",
          [snapshotIds[i], tenantId, workspaceId, operationIds[i], actorSubject,
            "tenants/" + tenantId + "/workspaces/" + workspaceId + "/snapshots/" + snapshotHashes[i] + ".snapshot.gz",
            snapshotHashes[i], digests[i]],
        );
        await client.query(
          "INSERT INTO app.local_worker_execution_grants (id,tenant_id,workspace_id,orchestration_id,task_id,snapshot_id,snapshot_sha256,workspace_revision,capability,task_digest,granted_by_subject,expires_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,0,'node_builtin_tests',$8,$9,now()+interval '30 minutes')",
          [grantIds[i], tenantId, workspaceId, orchestrationId, taskIds[i], snapshotIds[i], snapshotHashes[i], digests[i], actorSubject],
        );
        await client.query(
          "UPDATE app.local_worker_execution_grants SET consumed_at=now() WHERE id=$1",
          [grantIds[i]],
        );
        await client.query(
          "INSERT INTO app.local_worker_jobs (id,tenant_id,workspace_id,orchestration_id,task_id,snapshot_id,capability,task_digest,workspace_revision,snapshot_sha256,snapshot_bytes,snapshot_files,max_runtime_ms,execution_grant_id,execution_grant_actor_subject) " +
          "VALUES ($1,$2,$3,$4,$5,$6,'node_builtin_tests',$7,0,$8,128,1,60000,$9,$10)",
          [jobIds[i], tenantId, workspaceId, orchestrationId, taskIds[i], snapshotIds[i], digests[i], snapshotHashes[i], grantIds[i], actorSubject],
        );
        if (i === 3) continue;
        await client.query(
          "UPDATE app.agent_tasks SET status='running',attempt_count=1,lease_owner=$3,lease_token=$4,lease_expires_at=$5,updated_at=now() " +
          "WHERE tenant_id=$1 AND id=$2",
          [tenantId, taskIds[i], workerId, leaseTokens[i], leaseExpiries[i]],
        );
        await client.query(
          "UPDATE app.local_worker_jobs SET status='leased',attempt_count=1,fencing_token=1,lease_worker_id=$3,lease_expires_at=$4,task_lease_token=$5,task_attempt_number=1 " +
          "WHERE tenant_id=$1 AND id=$2",
          [tenantId, jobIds[i], workerId, leaseExpiries[i], leaseTokens[i]],
        );
        await client.query(
          "INSERT INTO app.local_worker_job_attempts (id,tenant_id,workspace_id,job_id,worker_id,attempt_number,fencing_token,lease_expires_at) " +
          "VALUES ($1,$2,$3,$4,$5,1,1,$6)",
          [attemptIds[i], tenantId, workspaceId, jobIds[i], workerId, leaseExpiries[i]],
        );
      }

      // Commit the fixture so two independent PostgreSQL connections can race.
      await client.query("COMMIT");

      const raceRevocationAgainst = async (
        compete: (other: DatabaseTransactionClient) => Promise<void>,
      ) => {
        let signalDiscovered!: () => void;
        let releaseDiscovery!: () => void;
        const discovered = new Promise<void>((resolve) => { signalDiscovered = resolve; });
        const continueRevocation = new Promise<void>((resolve) => { releaseDiscovery = resolve; });
        let pausedAfterDiscovery = false;
        const barrierAdapter = {
          query: async (sql: string, values?: unknown[]) => {
            const result = await client.query(sql, values);
            if (!pausedAfterDiscovery && sql.includes("FROM app.local_worker_jobs") &&
                sql.includes("lease_worker_id = $3::uuid") && sql.includes("status = 'leased'")) {
              pausedAfterDiscovery = true;
              signalDiscovered();
              await continueRevocation;
            }
            return result;
          },
          release: () => undefined,
        } as unknown as DatabaseTransactionClient;

        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await client.query("SET LOCAL ROLE ed_table_owner");
        const racingRevocation = revokeLocalWorker(barrierAdapter, { tenantId, workspaceId, workerId, actorSubject });
        await discovered;
        const otherClient = await pool.connect();
        try {
          await otherClient.query("BEGIN ISOLATION LEVEL READ COMMITTED");
          await otherClient.query("SET LOCAL ROLE ed_table_owner");
          const otherAdapter = {
            query: (sql: string, values?: unknown[]) => otherClient.query(sql, values),
            release: () => undefined,
          } as unknown as DatabaseTransactionClient;
          await compete(otherAdapter);
          await otherClient.query("COMMIT");
        } catch (error) {
          await otherClient.query("ROLLBACK").catch(() => undefined);
          releaseDiscovery();
          await racingRevocation.catch(() => undefined);
          await client.query("ROLLBACK").catch(() => undefined);
          throw error;
        } finally {
          otherClient.release();
        }

        releaseDiscovery();
        const revocation = await racingRevocation;
        expect(revocation.kind).toBe("retryable-conflict");
        await client.query("COMMIT");
      };

      let claimedAttemptId: string | undefined;
      let claimedFencingToken: string | undefined;
      await raceRevocationAgainst(async (other) => {
        const claimed = await claimLocalWorkerJob(other, { tenantId, workspaceId, workerId });
        expect(claimed.kind).toBe("claimed");
        if (claimed.kind === "claimed") {
          expect(claimed.job.jobId).toBe(jobIds[3]);
          claimedAttemptId = claimed.job.attemptId;
          claimedFencingToken = claimed.job.fencingToken;
        }
      });
      if (!claimedAttemptId || !claimedFencingToken) throw new Error("Claim race did not produce a fenced attempt.");

      await raceRevocationAgainst(async (other) => {
        const result = await submitLocalWorkerJobResult(other, {
          workerId,
          tenantId,
          workspaceId,
          result: {
            protocolVersion: 1,
            jobId: jobIds[1]!,
            attemptId: attemptIds[1]!,
            workerId,
            fencingToken: "1",
            capability: "node_builtin_tests",
            status: "passed",
            exitCode: 0,
            snapshotSha256: snapshotHashes[1]!,
            durationMs: 900,
            runtimeId: "oci:sha256:revocation-race-runtime",
            stdout: "bounded checks passed",
            stderr: "",
            artifacts: [],
          },
        });
        expect(result.kind).toBe("accepted");
      });
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE ed_table_owner");
      const pendingAcceptance = await client.query(
        "SELECT status, lease_owner, lease_token, lease_expires_at, error_code FROM app.agent_tasks WHERE tenant_id=$1 AND id=$2",
        [tenantId, taskIds[1]],
      );
      expect(pendingAcceptance.rows[0]).toMatchObject({
        status: "running",
        lease_owner: null,
        lease_token: null,
        lease_expires_at: null,
        error_code: "local_worker_evidence_pending_acceptance",
      });
      await client.query("COMMIT");

      await raceRevocationAgainst(async (other) => {
        const cancelled = await cancelLocalWorkerJob(other, {
          tenantId, workspaceId, jobId: jobIds[0]!, actorSubject,
        });
        expect(cancelled.kind).toBe("cancelled");
      });

      // Let only the third original lease expire, then race expiry recovery against revocation.
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      await raceRevocationAgainst(async (other) => {
        const recovered = await recoverExpiredLocalWorkerJobs(other, { tenantId, workspaceId, limit: 25 });
        expect(recovered).toEqual({ recovered: 1, requeued: 1, exhausted: 0 });
      });

      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query("SET LOCAL ROLE ed_table_owner");
      await client.query("SAVEPOINT revoke_attempt");

      let signalRenewalDiscovery!: () => void;
      let releaseRenewalDiscovery!: () => void;
      const renewalDiscovered = new Promise<void>((resolve) => { signalRenewalDiscovery = resolve; });
      const continueRenewalRevocation = new Promise<void>((resolve) => { releaseRenewalDiscovery = resolve; });
      let pausedRenewalDiscovery = false;
      const renewalBarrierAdapter = {
        query: async (sql: string, values?: unknown[]) => {
          const result = await client.query(sql, values);
          if (!pausedRenewalDiscovery && sql.includes("FROM app.local_worker_jobs") &&
              sql.includes("lease_worker_id = $3::uuid") && sql.includes("status = 'leased'")) {
            pausedRenewalDiscovery = true;
            signalRenewalDiscovery();
            await continueRenewalRevocation;
          }
          return result;
        },
        release: () => undefined,
      } as unknown as DatabaseTransactionClient;
      const racingRenewalRevocation = revokeLocalWorker(renewalBarrierAdapter, {
        tenantId, workspaceId, workerId, actorSubject,
      });
      await renewalDiscovered;
      const renewer = await pool.connect();
      try {
        await renewer.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await renewer.query("SET LOCAL ROLE ed_table_owner");
        const renewed = await renewLocalWorkerJobLease({
          query: (sql: string, values?: unknown[]) => renewer.query(sql, values),
          release: () => undefined,
        } as unknown as DatabaseTransactionClient, {
          tenantId, workspaceId, workerId, jobId: jobIds[3]!,
          attemptId: claimedAttemptId!, fencingToken: claimedFencingToken!,
        });
        expect(renewed.kind).toBe("renewed");
        await renewer.query("COMMIT");
      } catch (error) {
        await renewer.query("ROLLBACK").catch(() => undefined);
        releaseRenewalDiscovery();
        await racingRenewalRevocation.catch(() => undefined);
        throw error;
      } finally {
        renewer.release();
      }
      releaseRenewalDiscovery();
      const rolledBack = await racingRenewalRevocation;
      expect(rolledBack).toEqual({ kind: "revoked", cancelledJobs: 1, timedOutTasks: 1 });
      const inside = await client.query(
        "SELECT worker.status AS worker_status, count(*) FILTER (WHERE job.status='cancelled')::int AS cancelled_jobs " +
        "FROM app.local_workers worker CROSS JOIN app.local_worker_jobs job " +
        "WHERE worker.id=$1 AND job.tenant_id=$2 GROUP BY worker.status",
        [workerId, tenantId],
      );
      expect(inside.rows[0]).toMatchObject({ worker_status: "revoked", cancelled_jobs: 2 });
      await client.query("ROLLBACK TO SAVEPOINT revoke_attempt");
      await client.query("RELEASE SAVEPOINT revoke_attempt");

      const afterRollback = await client.query(
        "SELECT worker.status AS worker_status, count(*) FILTER (WHERE job.status='leased')::int AS leased_jobs, " +
        "count(*) FILTER (WHERE attempt.status='leased')::int AS leased_attempts, " +
        "count(*) FILTER (WHERE task.status='running')::int AS running_tasks " +
        "FROM app.local_workers worker " +
        "JOIN app.local_worker_jobs job ON job.tenant_id=worker.tenant_id AND job.workspace_id=worker.workspace_id " +
        "JOIN app.local_worker_job_attempts attempt ON attempt.tenant_id=job.tenant_id AND attempt.workspace_id=job.workspace_id AND attempt.job_id=job.id " +
        "JOIN app.agent_tasks task ON task.tenant_id=job.tenant_id AND task.workspace_id=job.workspace_id AND task.orchestration_id=job.orchestration_id AND task.id=job.task_id " +
        "WHERE worker.id=$1 GROUP BY worker.id, worker.status",
        [workerId],
      );
      expect(afterRollback.rows[0]).toEqual({
        worker_status: "active", leased_jobs: 1, leased_attempts: 1, running_tasks: 3,
      });

      const committed = await revokeLocalWorker(adapter, { tenantId, workspaceId, workerId, actorSubject });
      expect(committed).toEqual({ kind: "revoked", cancelledJobs: 1, timedOutTasks: 1 });

      const final = await client.query(
        "SELECT worker.status AS worker_status, orchestration.status AS orchestration_status, " +
        "count(DISTINCT job.id) FILTER (WHERE job.status='cancelled')::int AS cancelled_jobs, " +
        "count(DISTINCT attempt.id) FILTER (WHERE attempt.status='cancelled')::int AS cancelled_attempts, " +
        "count(DISTINCT task.id) FILTER (WHERE task.status='timed-out')::int AS timed_out_tasks, " +
        "count(DISTINCT job.id) FILTER (WHERE job.status='passed')::int AS passed_jobs, " +
        "count(DISTINCT task.id) FILTER (WHERE task.error_code='local_worker_evidence_pending_acceptance')::int AS pending_acceptance_tasks, " +
        "count(DISTINCT job.id) FILTER (WHERE job.status='queued')::int AS queued_jobs, " +
        "(SELECT count(*)::int FROM app.local_worker_job_attempts attempt " +
        "WHERE attempt.tenant_id=worker.tenant_id AND attempt.workspace_id=worker.workspace_id " +
        "AND attempt.worker_id=worker.id AND attempt.status='expired') AS expired_attempts, " +
        "count(DISTINCT task.id) FILTER (WHERE task.status='running' AND task.lease_expires_at <= now())::int AS expired_running_tasks " +
        "FROM app.local_workers worker " +
        "JOIN app.local_worker_jobs job ON job.tenant_id=worker.tenant_id AND job.workspace_id=worker.workspace_id " +
        "JOIN app.local_worker_job_attempts attempt ON attempt.tenant_id=job.tenant_id AND attempt.workspace_id=job.workspace_id AND attempt.job_id=job.id " +
        "JOIN app.agent_tasks task ON task.tenant_id=job.tenant_id AND task.workspace_id=job.workspace_id AND task.orchestration_id=job.orchestration_id AND task.id=job.task_id " +
        "JOIN app.agent_orchestrations orchestration ON orchestration.tenant_id=worker.tenant_id AND orchestration.workspace_id=worker.workspace_id AND orchestration.id=job.orchestration_id " +
        "WHERE worker.id=$1 GROUP BY worker.status,orchestration.status",
        [workerId],
      );
      expect(final.rows[0]).toEqual({
        worker_status: "revoked",
        orchestration_status: "running",
        cancelled_jobs: 2,
        cancelled_attempts: 2,
        timed_out_tasks: 2,
        passed_jobs: 1,
        pending_acceptance_tasks: 1,
        queued_jobs: 1,
        expired_attempts: 1,
        expired_running_tasks: 1,
      });
      const audits = await client.query(
        "SELECT count(*)::int AS count FROM app.audit_events WHERE tenant_id=$1 AND workspace_id=$2 AND event_type='worker.revoked'",
        [tenantId, workspaceId],
      );
      expect(audits.rows[0]?.count).toBe(1);
      await client.query("COMMIT");
      const durable = await pool.query(
        "SELECT worker.status AS worker_status, count(*) FILTER (WHERE job.status='cancelled')::int AS cancelled_jobs, " +
        "count(*) FILTER (WHERE job.status='passed')::int AS passed_jobs, " +
        "count(*) FILTER (WHERE task.status='timed-out')::int AS timed_out_tasks, " +
        "count(*) FILTER (WHERE task.error_code='local_worker_evidence_pending_acceptance')::int AS pending_acceptance_tasks, " +
        "count(*) FILTER (WHERE job.status='queued')::int AS queued_jobs, " +
        "(SELECT count(*)::int FROM app.local_worker_job_attempts attempt " +
        "WHERE attempt.tenant_id=worker.tenant_id AND attempt.workspace_id=worker.workspace_id " +
        "AND attempt.worker_id=worker.id AND attempt.status='expired') AS expired_attempts, " +
        "count(*) FILTER (WHERE task.status='running' AND task.lease_expires_at <= now())::int AS expired_running_tasks " +
        "FROM app.local_workers worker " +
        "JOIN app.local_worker_jobs job ON job.tenant_id=worker.tenant_id AND job.workspace_id=worker.workspace_id " +
        "JOIN app.agent_tasks task ON task.tenant_id=job.tenant_id AND task.workspace_id=job.workspace_id AND task.orchestration_id=job.orchestration_id AND task.id=job.task_id " +
        "WHERE worker.id=$1 GROUP BY worker.status",
        [workerId],
      );
      expect(durable.rows[0]).toEqual({
        worker_status: "revoked", cancelled_jobs: 2, passed_jobs: 1,
        timed_out_tasks: 2, pending_acceptance_tasks: 1,
        queued_jobs: 1, expired_attempts: 1, expired_running_tasks: 1,
      });
    } finally {
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE ed_table_owner");
      // Task and orchestration activity records are append-only. Preserve their parent tenant/workspace/task history in the disposable test database; remove only mutable worker execution children.
      await client.query("DELETE FROM app.local_worker_job_results WHERE tenant_id=$1", [tenantId]);
      await client.query("DELETE FROM app.local_worker_job_attempts WHERE tenant_id=$1", [tenantId]);
      await client.query("DELETE FROM app.local_worker_jobs WHERE tenant_id=$1", [tenantId]);
      await client.query("DELETE FROM app.local_worker_execution_grants WHERE tenant_id=$1", [tenantId]);
      await client.query("DELETE FROM app.local_workers WHERE tenant_id=$1", [tenantId]);
      await client.query("DELETE FROM app.workspace_snapshots WHERE tenant_id=$1", [tenantId]);
      await client.query("DELETE FROM app.operations WHERE tenant_id=$1", [tenantId]);
      await client.query("COMMIT");
      client.release();
      await pool.end();
    }
  }, 60_000);
});
