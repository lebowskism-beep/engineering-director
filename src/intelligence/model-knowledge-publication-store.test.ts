import { describe, expect, it, vi } from "vitest";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import type { ModelKnowledgePublicationTransactionRunner } from "./model-knowledge-publication-store.js";
import { createModelKnowledgePublicationStore } from "./model-knowledge-publication-store.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const userSubject = "verified-user-123";
const modelId = "local/qwen3.5:9b";

function harness(rows: unknown[] = []) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("FROM app.workspaces")) {
      return { rows: [{ workspaceId, status: "active", role: "member" }], rowCount: 1 };
    }
    if (sql.includes("FROM app.model_knowledge_publications")) {
      return { rows, rowCount: rows.length };
    }
    throw new Error("Unexpected database query.");
  });
  const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
  const transaction: ModelKnowledgePublicationTransactionRunner = async <T>(
    work: (db: DatabaseTransactionClient) => Promise<T>,
  ): Promise<T> => work(client);
  return { query, store: createModelKnowledgePublicationStore(transaction) };
}

describe("model knowledge publication store", () => {
  it("loads only active exact-model publications within the authenticated workspace", async () => {
    const row = {
      id: "30000000-0000-4000-8000-000000000003",
      tenantId,
      workspaceId,
      targetModelId: modelId,
      content: "A verified Academy claim.",
      authorId: "academy-author",
      validatorId: "independent-reviewer",
      validation: "validated",
      confidence: "0.950",
      verifiedAt: new Date("2026-12-29T08:00:00.000Z"),
      evidence: [{
        sourceId: "review:claim:1",
        sourceRevision: "abc123",
        kind: "test_backed",
        observedAt: "2026-12-29T07:55:00.000Z",
      }],
    };
    const h = harness([row]);
    const result = await h.store.retrieveActive({ tenantId, workspaceId, userSubject, modelId });
    expect(result).toEqual([{
      id: row.id,
      tenantId,
      workspaceId,
      targetModelId: modelId,
      content: row.content,
      authorId: row.authorId,
      validatorId: row.validatorId,
      validation: "validated",
      confidence: 0.95,
      verifiedAt: "2026-12-29T08:00:00.000Z",
      evidence: row.evidence,
    }]);
    const sql = h.query.mock.calls[1]?.[0] ?? "";
    expect(sql).toContain("publication.target_model_id = $3");
    expect(sql).toContain("publication.tenant_id = $1::uuid");
    expect(sql).toContain("publication.workspace_id = $2::uuid");
    expect(sql).toContain("NOT EXISTS");
    expect(sql).toContain("app.model_knowledge_publication_revocations");
  });

  it("rejects invalid model scope before opening a transaction", async () => {
    const h = harness();
    await expect(h.store.retrieveActive({ tenantId, workspaceId, userSubject, modelId: "" }))
      .rejects.toThrow("exact selected model ID");
    expect(h.query).not.toHaveBeenCalled();
  });

  it("rejects inactive workspace membership", async () => {
    const query = vi.fn(async () => ({ rows: [{ workspaceId, status: "archived", role: "member" }], rowCount: 1 }));
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    const transaction: ModelKnowledgePublicationTransactionRunner = async <T>(
      work: (db: DatabaseTransactionClient) => Promise<T>,
    ): Promise<T> => work(client);
    const store = createModelKnowledgePublicationStore(transaction);
    await expect(store.retrieveActive({ tenantId, workspaceId, userSubject, modelId }))
      .rejects.toThrow("active workspace membership");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("publishes only through an active non-viewer workspace membership", async () => {
    const publicationId = "40000000-0000-4000-8000-000000000004";
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ workspaceId, status: "active", role: "member" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: publicationId }], rowCount: 1 });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    const transaction: ModelKnowledgePublicationTransactionRunner = async <T>(
      work: (db: DatabaseTransactionClient) => Promise<T>,
    ): Promise<T> => work(client);
    const store = createModelKnowledgePublicationStore(transaction);
    await expect(store.publish({
      tenantId, workspaceId, userSubject,
      insightId: "50000000-0000-4000-8000-000000000005",
      modelId,
    })).resolves.toBe(publicationId);
    expect(query.mock.calls[1]?.[0]).toContain("INSERT INTO app.model_knowledge_publications");
    expect(query.mock.calls[1]?.[0]).toContain("ON CONFLICT");
  });

  it("records revocation as a separate append-only event", async () => {
    const revocationId = "60000000-0000-4000-8000-000000000006";
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ workspaceId, status: "active", role: "owner" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: revocationId }], rowCount: 1 });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    const transaction: ModelKnowledgePublicationTransactionRunner = async <T>(
      work: (db: DatabaseTransactionClient) => Promise<T>,
    ): Promise<T> => work(client);
    const store = createModelKnowledgePublicationStore(transaction);
    await expect(store.revoke({
      tenantId, workspaceId, userSubject,
      publicationId: "30000000-0000-4000-8000-000000000003",
      reason: "The supporting evidence was superseded.",
    })).resolves.toBe(revocationId);
    expect(query.mock.calls[1]?.[0]).toContain("INSERT INTO app.model_knowledge_publication_revocations");
    expect(query.mock.calls[1]?.[0]).toContain("ON CONFLICT");
  });

  it("does not allow viewers to publish or revoke Academy knowledge", async () => {
    const query = vi.fn(async () => ({
      rows: [{ workspaceId, status: "active", role: "viewer" }],
      rowCount: 1,
    }));
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    const transaction: ModelKnowledgePublicationTransactionRunner = async <T>(
      work: (db: DatabaseTransactionClient) => Promise<T>,
    ): Promise<T> => work(client);
    const store = createModelKnowledgePublicationStore(transaction);
    await expect(store.publish({
      tenantId, workspaceId, userSubject,
      insightId: "50000000-0000-4000-8000-000000000005",
      modelId,
    })).rejects.toThrow("Viewer membership");
    await expect(store.revoke({
      tenantId, workspaceId, userSubject,
      publicationId: "30000000-0000-4000-8000-000000000003",
      reason: "Remove outdated evidence.",
    })).rejects.toThrow("Viewer membership");
    expect(query).toHaveBeenCalledTimes(2);
  });


  it("independently validates snapshot provenance and publishes atomically", async () => {
    const insightId = "70000000-0000-4000-8000-000000000007";
    const snapshotId = "80000000-0000-4000-8000-000000000008";
    const publicationId = "90000000-0000-4000-8000-000000000009";
    const snapshotChecksum = "c".repeat(64);
    const insightRow = {
      id: insightId,
      tenantId,
      workspaceId,
      snapshotId,
      claim: "A verified claim grounded in the source snapshot.",
      evidence: [{
        kind: "test_backed",
        sourceId: "source-1",
        sourceRevision: "abc123",
        observedAt: "2026-12-29T07:45:00.000Z",
      }],
      confidence: "0.950",
      validation: "proposed",
      authorId: "academy-author",
      priorInsightIds: [],
      snapshotChecksum,
      snapshotManifest: {
        schemaVersion: 1,
        snapshotId,
        tenantId,
        projectId: workspaceId,
        createdAt: "2026-12-29T07:50:00.000Z",
        sourceRecordIds: ["source-1"],
        checksumSha256: snapshotChecksum,
        parentSnapshotIds: [],
      },
    };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM app.workspaces")) {
        return { rows: [{ workspaceId, status: "active", role: "member" }], rowCount: 1 };
      }
      if (sql.includes("FROM app.knowledge_insights AS insight")) {
        return { rows: [insightRow], rowCount: 1 };
      }
      if (sql.includes("UPDATE app.knowledge_insights")) {
        return { rows: [{ id: insightId }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO app.model_knowledge_publications")) {
        return { rows: [{ id: publicationId }], rowCount: 1 };
      }
      throw new Error("Unexpected database query.");
    });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    const transaction: ModelKnowledgePublicationTransactionRunner = async <T>(
      work: (db: DatabaseTransactionClient) => Promise<T>,
    ): Promise<T> => work(client);
    const store = createModelKnowledgePublicationStore(transaction);
    const result = await store.reviewAndPublish({
      tenantId, workspaceId, userSubject, insightId, modelId,
      expectedClaim: insightRow.claim,
    });
    expect(result).toMatchObject({ publicationId, insightId, modelId });
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[2]?.[0]).toContain("validator_subject = $4");
    expect(query.mock.calls[3]?.[0]).toContain("INSERT INTO app.model_knowledge_publications");
  });

  it("rejects a stale reviewer approval when the persisted claim has changed", async () => {
    const insightId = "70000000-0000-4000-8000-000000000007";
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM app.workspaces")) {
        return { rows: [{ workspaceId, status: "active", role: "member" }], rowCount: 1 };
      }
      if (sql.includes("FROM app.knowledge_insights AS insight")) {
        return {
          rows: [{
            id: insightId,
            tenantId,
            workspaceId,
            snapshotId: "80000000-0000-4000-8000-000000000008",
            claim: "The persisted claim has changed.",
            evidence: [],
            confidence: "0.950",
            validation: "proposed",
            authorId: "academy-author",
            priorInsightIds: [],
            snapshotManifest: {},
            snapshotChecksum: "c".repeat(64),
          }],
          rowCount: 1,
        };
      }
      throw new Error("The stale claim must be rejected before mutation.");
    });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    const transaction: ModelKnowledgePublicationTransactionRunner = async <T>(
      work: (db: DatabaseTransactionClient) => Promise<T>,
    ): Promise<T> => work(client);
    const store = createModelKnowledgePublicationStore(transaction);
    await expect(store.reviewAndPublish({
      tenantId, workspaceId, userSubject, insightId, modelId,
      expectedClaim: "The claim the reviewer actually approved.",
    })).rejects.toThrow("claim changed after reviewer approval");
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("refuses self-review before updating or publishing an insight", async () => {
    const insightId = "70000000-0000-4000-8000-000000000007";
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM app.workspaces")) {
        return { rows: [{ workspaceId, status: "active", role: "member" }], rowCount: 1 };
      }
      if (sql.includes("FROM app.knowledge_insights AS insight")) {
        return {
          rows: [{
            id: insightId,
            tenantId,
            workspaceId,
            snapshotId: "80000000-0000-4000-8000-000000000008",
            claim: "A proposed claim.",
            evidence: [],
            confidence: "0.950",
            validation: "proposed",
            authorId: userSubject,
            priorInsightIds: [],
            snapshotManifest: {},
            snapshotChecksum: "c".repeat(64),
          }],
          rowCount: 1,
        };
      }
      throw new Error("Unexpected database query.");
    });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    const transaction: ModelKnowledgePublicationTransactionRunner = async <T>(
      work: (db: DatabaseTransactionClient) => Promise<T>,
    ): Promise<T> => work(client);
    const store = createModelKnowledgePublicationStore(transaction);
    await expect(store.reviewAndPublish({
      tenantId, workspaceId, userSubject, insightId, modelId,
      expectedClaim: "A proposed claim.",
    })).rejects.toThrow("reviewer different from the original author");
    expect(query).toHaveBeenCalledTimes(2);
  });

});
