import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import type { OrchestrationTransactionRunner } from "./durable-orchestration-store.js";
import { createDurableOrchestrationStore } from "./durable-orchestration-store.js";
import type { OrchestrationTask } from "./task-graph.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const orchestrationId = "30000000-0000-4000-8000-000000000003";
const userSubject = "verified-user-123";

function task(id: string, overrides: Partial<OrchestrationTask> = {}): OrchestrationTask {
  return {
    id,
    orchestrationId,
    tenantId,
    projectId: workspaceId,
    role: "researcher",
    objective: `Research ${id}`,
    acceptanceCriteria: ["Return cited findings"],
    dependencies: [],
    status: "queued",
    attemptCount: 0,
    maxAttempts: 2,
    retryable: true,
    idempotencyKey: `idem-${id}`,
    modelPolicy: {
      requiredCapabilities: ["text"],
      billingClass: "free-only",
      privacyClass: "project-confidential",
    },
    ...overrides,
  };
}

function createHarness(responses: Array<{ rows?: unknown[]; rowCount?: number | null }>) {
  const queue = [...responses];
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => {
    const response = queue.shift();
    if (!response) throw new Error("Unexpected database query.");
    return { rows: response.rows ?? [], rowCount: response.rowCount ?? 0 };
  });
  const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
  const transaction: OrchestrationTransactionRunner = async <T>(
    work: (db: DatabaseTransactionClient) => Promise<T>,
  ): Promise<T> => work(client);
  return { query, store: createDurableOrchestrationStore(transaction) };
}

function access(role = "member") {
  return { rows: [{ workspaceId, status: "active", role }], rowCount: 1 };
}

describe("durable orchestration store", () => {
  it("cancels all nonterminal tasks, clears worker leases, and records activity through task triggers", async () => {
    const harness = createHarness([
      access("member"),
      { rows: [{ status: "running" }], rowCount: 1 },
      { rows: [{ status: "active" }], rowCount: 1 },
      { rows: [{ id: "40000000-0000-4000-8000-000000000004" }], rowCount: 3 },
      { rowCount: 0 }, // revoke unused task grants
      { rows: [], rowCount: 0 }, // lock leased workers
      { rows: [], rowCount: 0 }, // lock live worker jobs
      { rows: [], rowCount: 0 }, // lock live worker attempts
      { rows: [{ set_config: "user" }], rowCount: 1 },
      { rowCount: 0 }, // cancel worker attempts
      { rowCount: 0 }, // cancel worker jobs
      { rowCount: 3 }, // cancel orchestration tasks
      { rowCount: 1 }, // mark orchestration cancelled
    ]);
    await expect(harness.store.cancelProjectRun({
      orchestrationId, tenantId, workspaceId, userSubject,
    })).resolves.toEqual({ kind: "cancelled", cancelledTaskCount: 3 });
    expect(harness.query.mock.calls[1]?.[0]).toContain("FOR UPDATE");
    expect(harness.query.mock.calls[2]?.[0]).toContain("FROM app.workspaces");
    expect(harness.query.mock.calls[2]?.[0]).toContain("FOR UPDATE");
    expect(harness.query.mock.calls[3]?.[0]).toContain("FROM app.agent_tasks");
    expect(harness.query.mock.calls[4]?.[0]).toContain("UPDATE app.local_worker_execution_grants");
    expect(harness.query.mock.calls[8]?.[0]).toContain("set_config('app.orchestration_actor_kind', 'user', true)");
    expect(harness.query.mock.calls[9]?.[0]).toContain("UPDATE app.local_worker_job_attempts");
    expect(harness.query.mock.calls[10]?.[0]).toContain("UPDATE app.local_worker_jobs");
    expect(harness.query.mock.calls[11]?.[0]).toContain("status IN ('queued', 'ready', 'running', 'waiting-for-approval')");
    expect(harness.query.mock.calls[11]?.[0]).toContain("lease_token = NULL");
    expect(harness.query.mock.calls[11]?.[0]).toContain("completed_at = now()");
    expect(harness.query.mock.calls[12]?.[0]).toContain("status = 'cancelled'");
    expect(harness.query.mock.calls[12]?.[1]).toEqual([tenantId, workspaceId, orchestrationId]);
  });

  it("returns not found for a missing run and does not update tasks", async () => {
    const harness = createHarness([access("member"), { rows: [], rowCount: 0 }]);
    await expect(harness.store.cancelProjectRun({
      orchestrationId, tenantId, workspaceId, userSubject,
    })).resolves.toEqual({ kind: "not-found" });
    expect(harness.query).toHaveBeenCalledTimes(2);
  });

  it("does not alter a terminal run", async () => {
    const harness = createHarness([
      access("member"),
      { rows: [{ status: "succeeded" }], rowCount: 1 },
    ]);
    await expect(harness.store.cancelProjectRun({
      orchestrationId, tenantId, workspaceId, userSubject,
    })).resolves.toEqual({ kind: "already-terminal", status: "succeeded" });
    expect(harness.query).toHaveBeenCalledTimes(2);
  });

  it("rejects viewer cancellation and malformed IDs before changing data", async () => {
    const viewer = createHarness([access("viewer")]);
    await expect(viewer.store.cancelProjectRun({
      orchestrationId, tenantId, workspaceId, userSubject,
    })).rejects.toThrow("Viewer membership cannot modify");
    const malformed = createHarness([]);
    await expect(malformed.store.cancelProjectRun({
      orchestrationId: "bad", tenantId, workspaceId, userSubject,
    })).rejects.toThrow("Orchestration ID must be a UUID");
    expect(malformed.query).not.toHaveBeenCalled();
  });

  it("lists bounded project summaries for an active viewer within the authenticated workspace", async () => {
    const summary = {
      id: orchestrationId, tenantId, workspaceId,
      projectName: "Dashboard", objective: "Deliver the control center",
      status: "running", taskCounts: { queued: 2, running: 1 },
      createdAt: "2026-12-29T10:00:00.000Z",
      updatedAt: "2026-12-29T10:05:00.000Z",
      startedAt: "2026-12-29T10:01:00.000Z", completedAt: null,
    };
    const harness = createHarness([access("viewer"), { rows: [summary], rowCount: 1 }]);
    await expect(harness.store.listProjectRuns({
      tenantId, workspaceId, userSubject, limit: 10,
    })).resolves.toEqual([{
      id: orchestrationId, projectName: "Dashboard",
      objective: "Deliver the control center", status: "running",
      taskCounts: { queued: 2, running: 1 },
      createdAt: summary.createdAt, updatedAt: summary.updatedAt,
      startedAt: summary.startedAt, completedAt: null,
    }]);
    expect(harness.query.mock.calls[1]?.[0]).toContain("project_name IS NOT NULL");
    expect(harness.query.mock.calls[1]?.[0]).toContain("ORDER BY orchestration.updated_at DESC");
    expect(harness.query.mock.calls[1]?.[0]).toContain("LIMIT $3");
    expect(harness.query.mock.calls[1]?.[0]).toContain("FOR SHARE OF orchestration");
    expect(harness.query.mock.calls[1]?.[1]).toEqual([tenantId, workspaceId, 10]);
  });

  it("returns an empty project list and rejects inactive memberships", async () => {
    const empty = createHarness([access("viewer"), { rows: [], rowCount: 0 }]);
    await expect(empty.store.listProjectRuns({
      tenantId, workspaceId, userSubject, limit: 5,
    })).resolves.toEqual([]);
    const denied = createHarness([{ rows: [], rowCount: 0 }]);
    await expect(denied.store.listProjectRuns({
      tenantId, workspaceId, userSubject, limit: 5,
    })).rejects.toThrow("active workspace membership");
    expect(denied.query).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid project-list limits before database access", async () => {
    for (const limit of [0, 21, 1.5, Number.NaN]) {
      const harness = createHarness([]);
      await expect(harness.store.listProjectRuns({
        tenantId, workspaceId, userSubject, limit,
      })).rejects.toThrow("limit must be an integer between 1 and 20");
      expect(harness.query).not.toHaveBeenCalled();
    }
  });

  it("rejects cross-workspace or malformed rows returned by the project list query", async () => {
    const harness = createHarness([
      access("viewer"),
      { rows: [{
        id: orchestrationId, tenantId,
        workspaceId: "90000000-0000-4000-8000-000000000009",
        projectName: "Out of scope", objective: "No", status: "running",
        taskCounts: {}, createdAt: "2026-12-29T10:00:00.000Z",
        updatedAt: "2026-12-29T10:00:00.000Z",
      }] },
    ]);
    await expect(harness.store.listProjectRuns({
      tenantId, workspaceId, userSubject, limit: 10,
    })).rejects.toThrow("invalid durable record");
  });

  it("retrieves a project run and task counts for an active viewer without granting write access", async () => {
    const record = {
      id: orchestrationId, tenantId, workspaceId,
      projectName: "Dashboard", objective: "Deliver the control center",
      brief: { projectName: "Dashboard" },
      planSnapshot: { phases: [{ name: "Build" }] },
      acceptanceCriteria: ["Works", "No production deployment"],
      requestKey: "brief-submit-001", sourceRevision: "abc123",
      planVersion: "v1", status: "running", maxConcurrency: 2,
      taskCounts: { queued: 2, running: 1, succeeded: 3 },
      createdAt: "2026-12-29T10:00:00.000Z",
      updatedAt: "2026-12-29T10:05:00.000Z",
      startedAt: "2026-12-29T10:01:00.000Z", completedAt: null,
    };
    const harness = createHarness([access("viewer"), { rows: [record], rowCount: 1 }]);
    await expect(harness.store.getProjectRun({
      orchestrationId, tenantId, workspaceId, userSubject,
    })).resolves.toEqual(record);
    expect(harness.query.mock.calls[1]?.[0]).toContain("app.agent_orchestrations");
    expect(harness.query.mock.calls[1]?.[0]).toContain("app.agent_tasks");
    expect(harness.query.mock.calls[1]?.[0]).toContain("project_name IS NOT NULL");
    expect(harness.query.mock.calls[1]?.[1]).toEqual([tenantId, workspaceId, orchestrationId]);
  });

  it("returns null for a missing run and denies inactive workspace membership", async () => {
    const missing = createHarness([access("viewer"), { rows: [], rowCount: 0 }]);
    await expect(missing.store.getProjectRun({
      orchestrationId, tenantId, workspaceId, userSubject,
    })).resolves.toBeNull();

    const denied = createHarness([{ rows: [], rowCount: 0 }]);
    await expect(denied.store.getProjectRun({
      orchestrationId, tenantId, workspaceId, userSubject,
    })).rejects.toThrow("active workspace membership");
    expect(denied.query).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed project-run IDs before database access", async () => {
    const harness = createHarness([]);
    await expect(harness.store.getProjectRun({
      orchestrationId: "not-a-uuid", tenantId, workspaceId, userSubject,
    })).rejects.toThrow("Orchestration ID must be a UUID");
    expect(harness.query).not.toHaveBeenCalled();
  });

  it("persists an authorized, validated DAG and its dependency edges atomically", async () => {
    const harness = createHarness([
      access(),
      { rowCount: 1 },
      { rowCount: 1 },
      { rowCount: 1 },
      { rowCount: 1 },
      { rowCount: 1 },
    ]);
    await expect(harness.store.create({
      id: orchestrationId,
      tenantId,
      workspaceId,
      userSubject,
      maxConcurrency: 2,
      planVersion: "plan-v1",
      tasks: [task("40000000-0000-4000-8000-000000000004"), task(
        "50000000-0000-4000-8000-000000000005",
        { dependencies: ["40000000-0000-4000-8000-000000000004"], executionTarget: "local_worker" },
      )],
    })).resolves.toEqual({ orchestrationId, created: true, status: "queued" });
    expect(harness.query).toHaveBeenCalledTimes(5);
    expect(harness.query.mock.calls[1]?.[0]).toContain("INSERT INTO app.agent_orchestrations");
    expect(harness.query.mock.calls[2]?.[0]).toContain("INSERT INTO app.agent_tasks");
    expect(harness.query.mock.calls[2]?.[0]).toContain("execution_target");
    expect(harness.query.mock.calls[3]?.[1]?.[13]).toBe("local_worker");
    expect(harness.query.mock.calls[4]?.[0]).toContain("INSERT INTO app.agent_task_dependencies");
  });

  it("persists the brief, plan snapshot, acceptance criteria, and request key atomically with the task graph", async () => {
    const projectRun = {
      projectName: "Dashboard",
      objective: "Deliver the control center",
      brief: { projectName: "Dashboard", objective: "Deliver the control center", repository: "acme/dashboard" },
      planSnapshot: { version: "v1", phases: [{ name: "Build", tasks: ["Implement"], acceptanceCriteria: ["Works"] }] },
      acceptanceCriteria: ["Works", "No production deployment"],
      idempotencyKey: "brief-submit-001",
      sourceRevision: "abc123",
    };
    const harness = createHarness([access(), { rowCount: 0 }, { rowCount: 1 }, { rowCount: 1 }]);
    await expect(harness.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 1, planVersion: "v1",
      projectRun,
      tasks: [task("40000000-0000-4000-8000-000000000004")],
    })).resolves.toEqual({ orchestrationId, created: true, status: "queued" });
    const insert = harness.query.mock.calls[2];
    expect(insert?.[0]).toContain("project_brief");
    expect(insert?.[0]).toContain("plan_snapshot");
    expect(insert?.[0]).toContain("acceptance_criteria");
    expect(insert?.[1]?.slice(6)).toEqual([
      projectRun.projectName, projectRun.objective,
      JSON.stringify(projectRun.brief), JSON.stringify(projectRun.planSnapshot),
      JSON.stringify(projectRun.acceptanceCriteria), projectRun.idempotencyKey,
      projectRun.sourceRevision,
      expect.stringMatching(/^[0-9a-f]{64}$/),
    ]);
    expect(insert?.[0]).toContain("request_fingerprint");
    expect(insert?.[0]).toContain("ON CONFLICT");
  });

  it("returns the original run for an identical request replay without duplicating tasks", async () => {
    const projectRun = {
      projectName: "Dashboard",
      objective: "Deliver the control center",
      brief: { projectName: "Dashboard", repository: "acme/dashboard" },
      planSnapshot: { phases: [{ name: "Build", tasks: ["Implement"] }] },
      acceptanceCriteria: ["Works"],
      idempotencyKey: "stable-request-key",
      sourceRevision: "abc123",
    };
    const first = createHarness([
      access(),
      { rowCount: 0 },
      { rows: [{ id: orchestrationId }], rowCount: 1 },
      { rowCount: 1 },
    ]);
    const firstTask = task("40000000-0000-4000-8000-000000000004", {
      objective: "Implement dashboard",
      idempotencyKey: "task-0",
    });
    await expect(first.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 1, planVersion: "v1", projectRun, tasks: [firstTask],
    })).resolves.toEqual({ orchestrationId, created: true, status: "queued" });
    const fingerprint = first.query.mock.calls[2]?.[1]?.[13];
    expect(fingerprint).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/));

    const replayId = "70000000-0000-4000-8000-000000000007";
    const replay = createHarness([
      access(),
      { rows: [{ id: orchestrationId, requestFingerprint: fingerprint, status: "running" }], rowCount: 1 },
    ]);
    const replayTask = task("80000000-0000-4000-8000-000000000008", {
      orchestrationId: replayId,
      objective: "Implement dashboard",
      idempotencyKey: "task-0",
    });
    await expect(replay.store.create({
      id: replayId, tenantId, workspaceId, userSubject,
      maxConcurrency: 1, planVersion: "v1", projectRun,
      expectedRepository: "acme/dashboard", requireStableWorkspace: true,
      tasks: [replayTask],
    })).resolves.toEqual({ orchestrationId, created: false, status: "running" });
    expect(replay.query).toHaveBeenCalledTimes(2);
    expect(replay.query.mock.calls[1]?.[0]).toContain("request_fingerprint");
    expect(replay.query.mock.calls[1]?.[0]).toContain("FOR SHARE");
  });

  it("resolves a concurrent unique-key insert collision to the committed project run", async () => {
    const projectRun = {
      projectName: "Dashboard",
      objective: "Deliver the control center",
      brief: { projectName: "Dashboard" },
      planSnapshot: { phases: [{ name: "Build" }] },
      acceptanceCriteria: ["Works"],
      idempotencyKey: "stable-request-key",
    };
    const fingerprintHarness = createHarness([
      access(),
      { rowCount: 0 },
      { rows: [{ id: orchestrationId }], rowCount: 1 },
      { rowCount: 1 },
    ]);
    await fingerprintHarness.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 1, planVersion: "v1", projectRun,
      tasks: [task("40000000-0000-4000-8000-000000000004", {
        objective: "Research project",
        idempotencyKey: "task-0",
      })],
    });
    const fingerprint = fingerprintHarness.query.mock.calls[2]?.[1]?.[13];

    const concurrentId = "70000000-0000-4000-8000-000000000007";
    const concurrent = createHarness([
      access(),
      { rowCount: 0 },
      { rowCount: 0 },
      { rows: [{ id: orchestrationId, requestFingerprint: fingerprint, status: "running" }], rowCount: 1 },
    ]);
    await expect(concurrent.store.create({
      id: concurrentId, tenantId, workspaceId, userSubject,
      maxConcurrency: 1, planVersion: "v1", projectRun,
      tasks: [task("80000000-0000-4000-8000-000000000008", {
        orchestrationId: concurrentId,
        objective: "Research project",
        idempotencyKey: "task-0",
      })],
    })).resolves.toEqual({ orchestrationId, created: false, status: "running" });
    expect(concurrent.query).toHaveBeenCalledTimes(4);
    expect(concurrent.query.mock.calls[3]?.[0]).toContain("request_fingerprint");
  });

  it("rejects reuse of a request key for a different project plan", async () => {
    const projectRun = {
      projectName: "Dashboard",
      objective: "Deliver the control center",
      brief: { projectName: "Dashboard" },
      planSnapshot: { phases: [{ name: "Build" }] },
      acceptanceCriteria: ["Works"],
      idempotencyKey: "stable-request-key",
    };
    const first = createHarness([
      access(),
      { rowCount: 0 },
      { rows: [{ id: orchestrationId }], rowCount: 1 },
      { rowCount: 1 },
    ]);
    await first.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 1, planVersion: "v1", projectRun,
      tasks: [task("40000000-0000-4000-8000-000000000004", { idempotencyKey: "task-0" })],
    });
    const fingerprint = first.query.mock.calls[2]?.[1]?.[13];
    const replay = createHarness([
      access(),
      { rows: [{ id: orchestrationId, requestFingerprint: fingerprint, status: "running" }], rowCount: 1 },
    ]);
    await expect(replay.store.create({
      id: "70000000-0000-4000-8000-000000000007", tenantId, workspaceId, userSubject,
      maxConcurrency: 1, planVersion: "v1",
      projectRun: { ...projectRun, objective: "A different objective" },
      tasks: [task("80000000-0000-4000-8000-000000000008", {
        orchestrationId: "70000000-0000-4000-8000-000000000007",
        idempotencyKey: "task-0",
      })],
    })).rejects.toThrow("already used for a different plan");
  });

  it("rejects oversized project-run metadata before database access", async () => {
    const harness = createHarness([]);
    await expect(harness.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 1, planVersion: "v1",
      projectRun: {
        projectName: "Dashboard", objective: "Deliver",
        brief: { payload: "x".repeat(33_000) }, planSnapshot: { phases: [] },
        acceptanceCriteria: ["Works"], idempotencyKey: "request-1",
      },
      tasks: [task("40000000-0000-4000-8000-000000000004")],
    })).rejects.toThrow("Project-run metadata is invalid");
    expect(harness.query).not.toHaveBeenCalled();
  });

  it("checks workspace stability and repository identity in the same create transaction", async () => {
    const repository = "acme/dashboard";
    const harness = createHarness([
      access(),
      access(),
      { rows: [{
        revision: "4",
        repository,
        repositoryCommit: "abc123",
        activeOperationId: null,
        leaseValid: null,
      }] },
      { rowCount: 1 },
      { rowCount: 1 },
    ]);
    await expect(harness.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 2, planVersion: "v1",
      expectedRepository: repository,
      requireStableWorkspace: true,
      tasks: [task("40000000-0000-4000-8000-000000000004")],
    })).resolves.toEqual({ orchestrationId, created: true, status: "queued" });
    expect(harness.query.mock.calls[2]?.[0]).toContain("FOR SHARE");
    expect(harness.query.mock.calls[3]?.[0]).toContain("INSERT INTO app.agent_orchestrations");
  });

  it("rejects a repository mismatch or active workspace operation before inserting", async () => {
    const mismatch = createHarness([
      access(),
      access(),
      { rows: [{
        revision: "4", repository: "other/repository", repositoryCommit: null,
        activeOperationId: null, leaseValid: null,
      }] },
    ]);
    await expect(mismatch.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 2, planVersion: "v1",
      expectedRepository: "acme/dashboard", requireStableWorkspace: true,
      tasks: [task("40000000-0000-4000-8000-000000000004")],
    })).rejects.toThrow("must match the selected workspace repository");
    expect(mismatch.query).toHaveBeenCalledTimes(3);

    const active = createHarness([
      access(),
      access(),
      { rows: [{
        revision: "4", repository: "acme/dashboard", repositoryCommit: null,
        activeOperationId: "active-operation", leaseValid: false,
      }] },
    ]);
    await expect(active.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 2, planVersion: "v1",
      expectedRepository: "acme/dashboard", requireStableWorkspace: true,
      tasks: [task("40000000-0000-4000-8000-000000000004")],
    })).rejects.toThrow("active or unresolved operation");
    expect(active.query).toHaveBeenCalledTimes(3);
  });

  it("requires a canonical repository when stable-workspace guarding is enabled", async () => {
    const harness = createHarness([]);
    await expect(harness.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 2, planVersion: "v1",
      requireStableWorkspace: true,
      tasks: [task("40000000-0000-4000-8000-000000000004")],
    })).rejects.toThrow("requires an expected repository");
    expect(harness.query).not.toHaveBeenCalled();
  });

  it("rejects invalid, cross-workspace, and non-queued DAGs before database access", async () => {
    const harness = createHarness([]);
    await expect(harness.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 2, planVersion: "v1",
      tasks: [task("40000000-0000-4000-8000-000000000004", { projectId: "other" })],
    })).rejects.toThrow("invalid or outside the authorized workspace");
    await expect(harness.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 2, planVersion: "v1",
      tasks: [task("40000000-0000-4000-8000-000000000004", { status: "running", attemptCount: 1 })],
    })).rejects.toThrow("outside the authorized workspace");
    expect(harness.query).not.toHaveBeenCalled();
  });

  it("denies viewer access to create operations", async () => {
    const harness = createHarness([access("viewer")]);
    await expect(harness.store.create({
      id: orchestrationId, tenantId, workspaceId, userSubject,
      maxConcurrency: 2, planVersion: "v1",
      tasks: [task("40000000-0000-4000-8000-000000000004")],
    })).rejects.toThrow("Viewer membership");
  });

  it("claims only dependency-satisfied work and enforces the orchestration concurrency cap", async () => {
    const harness = createHarness([
      access(),
      { rows: [{ maxConcurrency: 2, status: "queued" }] },
      { rowCount: 0 },
      { rows: [{ count: 1 }] },
      { rows: [{ id: "40000000-0000-4000-8000-000000000004" }], rowCount: 1 },
      { rows: [{ id: "40000000-0000-4000-8000-000000000004" }], rowCount: 1 },
      { rows: [{
        id: "40000000-0000-4000-8000-000000000004",
        orchestrationId,
        tenantId,
        projectId: workspaceId,
        role: "researcher",
        objective: "Root task",
        acceptanceCriteria: [],
        dependencies: [],
        status: "running",
        attemptCount: 1,
        maxAttempts: 2,
        retryable: true,
        idempotencyKey: "root-idem",
        modelPolicy: { requiredCapabilities: ["text"], billingClass: "free-only", privacyClass: "project-confidential" },
        assignedProvider: null,
        assignedModel: null,
        leaseOwner: "worker-a",
        leaseToken: "60000000-0000-4000-8000-000000000006",
        leaseExpiresAt: "2026-12-24T16:00:00.000Z",
      }] },
      { rows: [{ status: "running" }, { status: "queued" }] },
      { rowCount: 1 },
    ]);
    const result = await harness.store.claimReadyTasks({
      orchestrationId, tenantId, workspaceId, userSubject, workerId: "worker-a", limit: 2,
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      status: "running", attemptCount: 1,
      lease: { workerId: "worker-a", token: "60000000-0000-4000-8000-000000000006" },
    });
    expect(harness.query.mock.calls[2]?.[0]).toContain("WITH RECURSIVE blocked_tasks");
    expect(harness.query.mock.calls[2]?.[0]).toContain("error_code = 'dependency_failed'");
    expect(harness.query.mock.calls[2]?.[0]).toContain("prerequisite.attempt_count >= prerequisite.max_attempts");
    expect(harness.query.mock.calls[4]?.[0]).toContain("NOT EXISTS");
    expect(harness.query.mock.calls[4]?.[0]).toContain("task.execution_target = 'provider'");
    expect(harness.query.mock.calls[4]?.[0]).toContain("SKIP LOCKED");
    expect(harness.query.mock.calls[4]?.[0]).toContain("SET status = 'ready'");
    expect(harness.query.mock.calls[5]?.[0]).toContain("SET status = 'running'");
    expect(harness.query.mock.calls[5]?.[0]).toContain("lease_token = gen_random_uuid()");
    expect(harness.query.mock.calls[5]?.[0]).toContain("attempt_count = attempt_count + 1");
  });

  it("uses optimistic expected-status transitions and refreshes orchestration lifecycle", async () => {
    const harness = createHarness([
      access(),
      { rows: [{ id: orchestrationId }], rowCount: 1 },
      { rows: [{
        id: "40000000-0000-4000-8000-000000000004",
        orchestrationId,
        tenantId,
        projectId: workspaceId,
        role: "researcher",
        objective: "Root task",
        acceptanceCriteria: [],
        dependencies: [],
        status: "running",
        attemptCount: 1,
        maxAttempts: 2,
        retryable: true,
        idempotencyKey: "root-idem",
        modelPolicy: { requiredCapabilities: ["text"], billingClass: "free-only", privacyClass: "project-confidential" },
        assignedProvider: null,
        assignedModel: null,
        leaseOwner: "worker-a",
        leaseToken: "60000000-0000-4000-8000-000000000006",
        leaseExpiresAt: "2026-12-24T16:00:00.000Z",
      }] },
      { rowCount: 1 },
      { rows: [{ status: "succeeded" }] },
      { rowCount: 1 },
    ]);
    const result = await harness.store.transitionTask({
      taskId: "40000000-0000-4000-8000-000000000004",
      orchestrationId, tenantId, workspaceId, userSubject,
      expectedStatus: "running", nextStatus: "succeeded",
      leaseToken: "60000000-0000-4000-8000-000000000006",
    });
    expect(result?.status).toBe("succeeded");
    expect(result?.lease).toBeUndefined();
    expect(harness.query.mock.calls[1]?.[0]).toContain("FROM app.agent_orchestrations");
    expect(harness.query.mock.calls[1]?.[0]).toContain("FOR UPDATE");
    expect(harness.query.mock.calls[2]?.[0]).toContain("FOR UPDATE OF task");
    expect(harness.query.mock.calls[3]?.[0]).toContain("completed_at");
    expect(harness.query.mock.calls[3]?.[0]).toContain("lease_token = $10::uuid");
    expect(harness.query.mock.calls[3]?.[0]).toContain("lease_expires_at > now()");
    expect(harness.query.mock.calls[5]?.[0]).toContain("UPDATE app.agent_orchestrations");
  });

  it("returns null when the caller's expected status is stale", async () => {
    const harness = createHarness([
      access(),
      { rows: [{ id: orchestrationId }], rowCount: 1 },
      { rows: [{
        id: "40000000-0000-4000-8000-000000000004",
        orchestrationId,
        tenantId,
        projectId: workspaceId,
        role: "researcher",
        objective: "Root task",
        acceptanceCriteria: [],
        dependencies: [],
        status: "succeeded",
        attemptCount: 1,
        maxAttempts: 2,
        retryable: true,
        idempotencyKey: "root-idem",
        modelPolicy: { requiredCapabilities: ["text"], billingClass: "free-only", privacyClass: "project-confidential" },
        assignedProvider: null,
        assignedModel: null,
      }] },
    ]);
    await expect(harness.store.transitionTask({
      taskId: "40000000-0000-4000-8000-000000000004",
      orchestrationId, tenantId, workspaceId, userSubject,
      expectedStatus: "running", nextStatus: "succeeded",
      leaseToken: "60000000-0000-4000-8000-000000000006",
    })).resolves.toBeNull();
    expect(harness.query).toHaveBeenCalledTimes(3);
    expect(harness.query.mock.calls[1]?.[0]).toContain("FOR UPDATE");
  });

  it("retries only retryable failed tasks below their attempt cap", async () => {
    const harness = createHarness([
      access(),
      { rows: [{ id: orchestrationId }], rowCount: 1 },
      { rows: [{
        id: "40000000-0000-4000-8000-000000000004",
        orchestrationId,
        tenantId,
        projectId: workspaceId,
        role: "researcher",
        objective: "Root task",
        acceptanceCriteria: [],
        dependencies: [],
        status: "failed",
        attemptCount: 1,
        maxAttempts: 2,
        retryable: true,
        idempotencyKey: "root-idem",
        modelPolicy: { requiredCapabilities: ["text"], billingClass: "free-only", privacyClass: "project-confidential" },
        assignedProvider: null,
        assignedModel: null,
      }] },
      { rowCount: 1 },
      { rows: [{ status: "queued" }] },
      { rowCount: 1 },
    ]);
    const result = await harness.store.retryTask({
      taskId: "40000000-0000-4000-8000-000000000004",
      orchestrationId, tenantId, workspaceId, userSubject,
    });
    expect(result?.status).toBe("queued");
    expect(harness.query.mock.calls[1]?.[0]).toContain("FOR UPDATE");
    expect(harness.query.mock.calls[2]?.[0]).toContain("FOR UPDATE OF task");
    expect(harness.query.mock.calls[3]?.[0]).toContain("status IN ('failed', 'timed-out')");
  });

  it("rejects running transitions without a lease token and blocks direct scheduler bypasses", async () => {
    const harness = createHarness([]);
    await expect(harness.store.transitionTask({
      taskId: "40000000-0000-4000-8000-000000000004",
      orchestrationId, tenantId, workspaceId, userSubject,
      expectedStatus: "running", nextStatus: "succeeded",
    })).rejects.toThrow("current lease token");
    await expect(harness.store.transitionTask({
      taskId: "40000000-0000-4000-8000-000000000004",
      orchestrationId, tenantId, workspaceId, userSubject,
      expectedStatus: "ready", nextStatus: "running",
    })).resolves.toBeNull();
    expect(harness.query).not.toHaveBeenCalled();
  });

  it("recovers only expired leases and fences stale workers by clearing the token", async () => {
    const harness = createHarness([
      access(),
      { rows: [{ id: orchestrationId }], rowCount: 1 },
      { rows: [{ id: "40000000-0000-4000-8000-000000000004" }] },
      { rows: [{ status: "timed-out" }, { status: "queued" }] },
      { rowCount: 1 },
    ]);
    const ids = await harness.store.recoverExpiredTaskLeases({
      orchestrationId, tenantId, workspaceId, userSubject, limit: 10,
    });
    expect(ids).toEqual(["40000000-0000-4000-8000-000000000004"]);
    expect(harness.query.mock.calls[1]?.[0]).toContain("FROM app.agent_orchestrations");
    expect(harness.query.mock.calls[1]?.[0]).toContain("FOR UPDATE");
    expect(harness.query.mock.calls[2]?.[0]).toContain("lease_expires_at <= now()");
    expect(harness.query.mock.calls[2]?.[0]).toContain("FOR UPDATE SKIP LOCKED");
    expect(harness.query.mock.calls[2]?.[0]).toContain("lease_token = NULL");
    expect(harness.query.mock.calls[2]?.[0]).toContain("'lease_expired'");
  });


  it("renews only the current unexpired worker lease", async () => {
    const token = "60000000-0000-4000-8000-000000000006";
    const harness = createHarness([
      access(),
      { rows: [{ leaseExpiresAt: "2026-12-24T16:01:00.000Z" }], rowCount: 1 },
    ]);
    await expect(harness.store.renewTaskLease({
      taskId: "40000000-0000-4000-8000-000000000004",
      orchestrationId, tenantId, workspaceId, userSubject,
      workerId: "worker-a", leaseToken: token, leaseDurationMs: 60_000,
    })).resolves.toBe("2026-12-24T16:01:00.000Z");
    expect(harness.query.mock.calls[1]?.[0]).toContain("lease_owner = $5");
    expect(harness.query.mock.calls[1]?.[0]).toContain("lease_token = $6::uuid");
    expect(harness.query.mock.calls[1]?.[0]).toContain("lease_expires_at > now()");
    expect(harness.query.mock.calls[1]?.[1]).toEqual([
      tenantId, workspaceId, orchestrationId,
      "40000000-0000-4000-8000-000000000004",
      "worker-a", token, 60_000,
    ]);
  });

  it("does not revive an expired lease", async () => {
    const harness = createHarness([access(), { rows: [], rowCount: 0 }]);
    await expect(harness.store.renewTaskLease({
      taskId: "40000000-0000-4000-8000-000000000004",
      orchestrationId, tenantId, workspaceId, userSubject,
      workerId: "worker-a",
      leaseToken: "60000000-0000-4000-8000-000000000006",
    })).resolves.toBeNull();
  });

});
