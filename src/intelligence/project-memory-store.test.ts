import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import type { ProjectMemoryTransactionRunner } from "./project-memory-store.js";
import { createProjectMemoryStore } from "./project-memory-store.js";
import type { ProjectMemoryRecord } from "./project-memory.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const userSubject = "verified-user-123";

function record(overrides: Partial<ProjectMemoryRecord> = {}): ProjectMemoryRecord {
  return {
    id: "30000000-0000-4000-8000-000000000003",
    tenantId,
    projectId: workspaceId,
    kind: "project_fact",
    content: "A verified project fact.",
    evidenceKind: "source_backed",
    sourceId: "repo:src/index.ts",
    sourceRevision: "abc123",
    observedAt: "2026-12-24T00:00:00.000Z",
    sensitivity: "project_confidential",
    status: "active",
    tokenEstimate: 12,
    ...overrides,
  };
}

function createHarness(
  responses: Array<{ rows?: unknown[]; rowCount?: number | null }>,
) {
  const queue = [...responses];
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => {
    const next = queue.shift();
    if (!next) throw new Error("Unexpected database query.");
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? 0 };
  });
  const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
  let transactionCalls = 0;
  const transaction: ProjectMemoryTransactionRunner = async <T>(
    work: (db: DatabaseTransactionClient) => Promise<T>,
  ): Promise<T> => {
    transactionCalls += 1;
    return work(client);
  };
  return { query, get transactionCalls() { return transactionCalls; }, store: createProjectMemoryStore(transaction) };
}

function access(role = "member", status = "active") {
  return { rows: [{ workspaceId, status, role }], rowCount: 1 };
}

describe("durable project memory store", () => {
  it("appends only active, validated records inside an authorized workspace transaction", async () => {
    const harness = createHarness([
      access(),
      { rows: [{ id: record().id }], rowCount: 1 },
    ]);
    await expect(harness.store.append({
      tenantId, workspaceId, userSubject, record: record(),
    })).resolves.toEqual(record());
    expect(harness.transactionCalls).toBe(1);
    expect(harness.query).toHaveBeenCalledTimes(2);
    expect(harness.query.mock.calls[1]?.[0]).toContain("INSERT INTO app.project_memory_records");
    expect(harness.query.mock.calls[1]?.[0]).toContain("ON CONFLICT (tenant_id, workspace_id, id) DO NOTHING");
  });

  it("rejects cross-workspace, malformed, and non-active records before database access", async () => {
    const harness = createHarness([]);
    await expect(harness.store.append({
      tenantId, workspaceId, userSubject, record: record({ projectId: "other-workspace" }),
    })).rejects.toThrow("invalid or outside");
    await expect(harness.store.append({
      tenantId, workspaceId, userSubject, record: record({ status: "archived" }),
    })).rejects.toThrow("invalid or outside");
    expect(harness.query).not.toHaveBeenCalled();
  });

  it("denies viewer writes and inactive workspace writes", async () => {
    const viewer = createHarness([access("viewer")]);
    await expect(viewer.store.append({
      tenantId, workspaceId, userSubject, record: record(),
    })).rejects.toThrow("Viewer membership");
    const archived = createHarness([access("member", "archived")]);
    await expect(archived.store.append({
      tenantId, workspaceId, userSubject, record: record(),
    })).rejects.toThrow("active workspace membership");
  });

  it("returns the existing immutable record for an identical append retry", async () => {
    const original = record();
    const persisted = {
      id: original.id,
      tenantId,
      workspaceId,
      memoryKind: original.kind,
      content: original.content,
      evidenceKind: original.evidenceKind,
      sourceRef: original.sourceId,
      sourceRevision: original.sourceRevision,
      sensitivity: original.sensitivity,
      status: original.status,
      tokenEstimate: original.tokenEstimate,
      supersedesRecordId: null,
      observedAt: new Date(original.observedAt),
      createdBySubject: userSubject,
    };
    const harness = createHarness([
      access(),
      { rows: [], rowCount: 0 },
      { rows: [persisted], rowCount: 1 },
    ]);
    await expect(harness.store.append({
      tenantId,
      workspaceId,
      userSubject,
      record: { ...original, observedAt: "2026-12-24T01:00:00.000Z" },
    })).resolves.toEqual(original);
    expect(harness.query).toHaveBeenCalledTimes(3);
    expect(harness.query.mock.calls[2]?.[0]).toContain("created_by_subject = $4");
  });

  it("rejects a conflicting or differently-owned existing memory ID", async () => {
    const original = record();
    const conflicting = {
      id: original.id,
      tenantId,
      workspaceId,
      memoryKind: original.kind,
      content: "Different immutable content.",
      evidenceKind: original.evidenceKind,
      sourceRef: original.sourceId,
      sourceRevision: original.sourceRevision,
      sensitivity: original.sensitivity,
      status: original.status,
      tokenEstimate: original.tokenEstimate,
      supersedesRecordId: null,
      observedAt: new Date(original.observedAt),
      createdBySubject: userSubject,
    };
    const harness = createHarness([
      access(),
      { rows: [], rowCount: 0 },
      { rows: [conflicting], rowCount: 1 },
    ]);
    await expect(harness.store.append({
      tenantId, workspaceId, userSubject, record: original,
    })).rejects.toThrow("conflicts with different immutable content");
  });

  it("does not return an existing memory ID owned by another user", async () => {
    const harness = createHarness([
      access(),
      { rows: [], rowCount: 0 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(harness.store.append({
      tenantId, workspaceId, userSubject, record: record(),
    })).rejects.toThrow("append is immutable");
  });

  it("retrieves only scoped, allowed-sensitivity, non-expired records", async () => {
    const row = {
      id: record().id,
      tenantId,
      workspaceId,
      memoryKind: "project_fact",
      content: "A verified project fact.",
      evidenceKind: "source_backed",
      sourceRef: "repo:src/index.ts",
      sourceRevision: "abc123",
      sensitivity: "project_confidential",
      status: "active",
      tokenEstimate: 12,
      supersedesRecordId: null,
      observedAt: new Date("2026-12-24T00:00:00.000Z"),
    };
    const harness = createHarness([access("viewer"), { rows: [row], rowCount: 1 }]);
    await expect(harness.store.retrieve({
      tenantId,
      workspaceId,
      userSubject,
      allowedSensitivity: ["project_confidential"],
    })).resolves.toEqual([record()]);
    expect(harness.query.mock.calls[1]?.[0]).toContain("tenant_id = $1::uuid");
    expect(harness.query.mock.calls[1]?.[0]).toContain("workspace_id = $2::uuid");
    expect(harness.query.mock.calls[1]?.[0]).toContain("expires_at IS NULL OR expires_at > now()");
  });

  it("rejects invalid limits and empty sensitivity grants without a database read", async () => {
    const harness = createHarness([]);
    await expect(harness.store.retrieve({
      tenantId, workspaceId, userSubject, allowedSensitivity: ["public"], limit: 201,
    })).rejects.toThrow("between 1 and 200");
    await expect(harness.store.retrieve({
      tenantId, workspaceId, userSubject, allowedSensitivity: [],
    })).resolves.toEqual([]);
    expect(harness.query).not.toHaveBeenCalled();
  });
});
