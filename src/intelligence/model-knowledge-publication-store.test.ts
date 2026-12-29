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
});
