import { isValidTenantId } from "../db/tenant-memberships.js";
import { findWorkspaceAccess } from "../db/workspaces.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import type { VerifiedModelKnowledgePublication } from "./model-knowledge-context.js";

export type ModelKnowledgePublicationTransactionRunner = <T>(
  work: (client: DatabaseTransactionClient) => Promise<T>,
) => Promise<T>;

export interface RetrieveModelKnowledgeInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  modelId: string;
  limit?: number;
}

export interface ModelKnowledgePublicationStore {
  retrieveActive(input: RetrieveModelKnowledgeInput): Promise<VerifiedModelKnowledgePublication[]>;
}

interface PublicationRow {
  id: string;
  tenantId: string;
  workspaceId: string;
  targetModelId: string;
  content: string;
  authorId: string;
  validatorId: string;
  validation: string;
  confidence: number | string;
  verifiedAt: string | Date;
  evidence: unknown;
}

function validateInput(input: RetrieveModelKnowledgeInput): number {
  if (!isValidTenantId(input.tenantId) || !isValidTenantId(input.workspaceId)) {
    throw new Error("Model knowledge retrieval requires valid tenant and workspace IDs.");
  }
  if (
    typeof input.userSubject !== "string" ||
    input.userSubject.length < 1 ||
    input.userSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.userSubject)
  ) {
    throw new Error("Model knowledge retrieval requires an authenticated user subject.");
  }
  if (
    typeof input.modelId !== "string" ||
    input.modelId.length < 1 ||
    input.modelId.length > 200 ||
    /[\u0000-\u001f\u007f]/.test(input.modelId)
  ) {
    throw new Error("Model knowledge retrieval requires the exact selected model ID.");
  }
  const limit = input.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new RangeError("Model knowledge retrieval limit must be between 1 and 200.");
  }
  return limit;
}

function parseEvidence(value: unknown): VerifiedModelKnowledgePublication["evidence"] {
  let parsed = value;
  if (typeof parsed === "string") {
    try { parsed = JSON.parse(parsed); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.map((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return { sourceId: "", kind: "inferred", observedAt: "" } as unknown as VerifiedModelKnowledgePublication["evidence"][number];
    }
    const record = item as Record<string, unknown>;
    return {
      sourceId: typeof record.sourceId === "string" ? record.sourceId : "",
      ...(typeof record.sourceRevision === "string" ? { sourceRevision: record.sourceRevision } : {}),
      kind: typeof record.kind === "string" ? record.kind : "inferred",
      observedAt: typeof record.observedAt === "string" ? record.observedAt : "",
    } as VerifiedModelKnowledgePublication["evidence"][number];
  });
}

function mapPublication(row: PublicationRow): VerifiedModelKnowledgePublication {
  return {
    id: row.id,
    tenantId: row.tenantId,
    workspaceId: row.workspaceId,
    targetModelId: row.targetModelId,
    content: row.content,
    authorId: row.authorId,
    validatorId: row.validatorId,
    validation: row.validation as "validated",
    confidence: Number(row.confidence),
    verifiedAt: new Date(row.verifiedAt).toISOString(),
    evidence: parseEvidence(row.evidence),
  };
}

/**
 * Reads currently active Academy publications on every call. Revocations are
 * checked in the same SQL statement, so a later inference call cannot reuse a
 * publication after it has been revoked.
 */
export function createModelKnowledgePublicationStore(
  withTransaction: ModelKnowledgePublicationTransactionRunner,
): ModelKnowledgePublicationStore {
  return {
    async retrieveActive(input): Promise<VerifiedModelKnowledgePublication[]> {
      const limit = validateInput(input);
      return withTransaction(async (client) => {
        const access = await findWorkspaceAccess(
          client,
          input.tenantId,
          input.workspaceId,
          input.userSubject,
        );
        if (!access || access.status !== "active") {
          throw new Error("An active workspace membership is required to read Academy publications.");
        }

        const result = await client.query(
          `SELECT
             publication.id,
             publication.tenant_id AS "tenantId",
             publication.workspace_id AS "workspaceId",
             publication.target_model_id AS "targetModelId",
             insight.claim AS content,
             insight.author_subject AS "authorId",
             insight.validator_subject AS "validatorId",
             insight.validation,
             insight.confidence,
             insight.validated_at AS "verifiedAt",
             insight.evidence
           FROM app.model_knowledge_publications AS publication
           JOIN app.knowledge_insights AS insight
             ON insight.tenant_id = publication.tenant_id
            AND insight.workspace_id = publication.workspace_id
            AND insight.id = publication.insight_id
           WHERE publication.tenant_id = $1::uuid
             AND publication.workspace_id = $2::uuid
             AND publication.target_model_id = $3
             AND insight.validation = 'validated'
             AND insight.validator_subject IS NOT NULL
             AND insight.validator_subject <> insight.author_subject
             AND insight.confidence >= 0.800
             AND insight.validated_at IS NOT NULL
             AND NOT EXISTS (
               SELECT 1
               FROM app.model_knowledge_publication_revocations AS revocation
               WHERE revocation.tenant_id = publication.tenant_id
                 AND revocation.workspace_id = publication.workspace_id
                 AND revocation.publication_id = publication.id
             )
           ORDER BY insight.validated_at DESC, publication.id ASC
           LIMIT $4`,
          [input.tenantId, input.workspaceId, input.modelId, limit],
        );
        return result.rows.map((row) => mapPublication(row as PublicationRow));
      });
    },
  };
}
