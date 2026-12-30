import { randomUUID } from "node:crypto";
import { isValidTenantId } from "../db/tenant-memberships.js";
import { findWorkspaceAccess } from "../db/workspaces.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import type { VerifiedModelKnowledgePublication } from "./model-knowledge-context.js";
import {
  canPromoteInsight,
  validateInsightAgainstSnapshot,
  type EvidenceReference,
  type SnapshotManifest,
  type SynthesizedInsight,
} from "./recursive-learning.js";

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

export interface PublishModelKnowledgeInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  insightId: string;
  modelId: string;
}

export interface ReviewAndPublishModelKnowledgeInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  insightId: string;
  modelId: string;
  expectedClaim: string;
}

export interface PublishedModelKnowledgeResult {
  publicationId: string;
  insightId: string;
  modelId: string;
  verifiedAt: string;
}

export interface RevokeModelKnowledgeInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  publicationId: string;
  reason: string;
}

export interface ModelKnowledgePublicationStore {
  retrieveActive(input: RetrieveModelKnowledgeInput): Promise<VerifiedModelKnowledgePublication[]>;
  publish(input: PublishModelKnowledgeInput): Promise<string>;
  reviewAndPublish(input: ReviewAndPublishModelKnowledgeInput): Promise<PublishedModelKnowledgeResult>;
  revoke(input: RevokeModelKnowledgeInput): Promise<string>;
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

interface ReviewableInsightRow {
  id: string;
  tenantId: string;
  workspaceId: string;
  snapshotId: string;
  claim: string;
  evidence: unknown;
  confidence: number | string;
  validation: string;
  authorId: string;
  priorInsightIds: unknown;
  snapshotManifest: unknown;
  snapshotChecksum: string;
}

const EVIDENCE_KINDS = new Set([
  "explicit_user", "source_backed", "execution_backed", "test_backed", "external", "inferred",
]);

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

function parseReviewEvidence(value: unknown): EvidenceReference[] | null {
  const parsed = parseJsonValue(value);
  if (!Array.isArray(parsed)) return null;
  const evidence: EvidenceReference[] = [];
  for (const item of parsed) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (
      typeof record.kind !== "string" || !EVIDENCE_KINDS.has(record.kind) ||
      typeof record.sourceId !== "string" || !record.sourceId.trim() ||
      typeof record.observedAt !== "string" || !Number.isFinite(Date.parse(record.observedAt)) ||
      (record.sourceRevision !== undefined && typeof record.sourceRevision !== "string")
    ) return null;
    evidence.push({
      kind: record.kind as EvidenceReference["kind"],
      sourceId: record.sourceId,
      ...(typeof record.sourceRevision === "string" ? { sourceRevision: record.sourceRevision } : {}),
      observedAt: record.observedAt,
    });
  }
  return evidence;
}

function parsePriorInsightIds(value: unknown): string[] | null {
  const parsed = parseJsonValue(value);
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string" && item.trim())) return null;
  return parsed;
}

function parseSnapshotManifest(value: unknown): SnapshotManifest | null {
  const parsed = parseJsonValue(value);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as SnapshotManifest;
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
    async publish(input): Promise<string> {
      validateInput({
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        userSubject: input.userSubject,
        modelId: input.modelId,
      });
      if (!isValidTenantId(input.insightId)) {
        throw new Error("Academy publication requires a valid validated-insight ID.");
      }
      return withTransaction(async (client) => {
        const access = await findWorkspaceAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        if (!access || access.status !== "active") {
          throw new Error("An active workspace membership is required to publish Academy knowledge.");
        }
        if (access.role === "viewer") {
          throw new Error("Viewer membership cannot publish Academy knowledge.");
        }
        const inserted = await client.query(
          `INSERT INTO app.model_knowledge_publications (
             id, tenant_id, workspace_id, insight_id, target_model_id, published_by_subject
           ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6)
           ON CONFLICT (tenant_id, workspace_id, insight_id, target_model_id) DO NOTHING
           RETURNING id`,
          [randomUUID(), input.tenantId, input.workspaceId, input.insightId, input.modelId, input.userSubject],
        );
        if (inserted.rowCount === 1) return (inserted.rows[0] as { id: string }).id;

        const existing = await client.query(
          `SELECT publication.id
           FROM app.model_knowledge_publications AS publication
           WHERE publication.tenant_id = $1::uuid
             AND publication.workspace_id = $2::uuid
             AND publication.insight_id = $3::uuid
             AND publication.target_model_id = $4
             AND NOT EXISTS (
               SELECT 1 FROM app.model_knowledge_publication_revocations AS revocation
               WHERE revocation.tenant_id = publication.tenant_id
                 AND revocation.workspace_id = publication.workspace_id
                 AND revocation.publication_id = publication.id
             )
           LIMIT 1`,
          [input.tenantId, input.workspaceId, input.insightId, input.modelId],
        );
        if (existing.rowCount !== 1) {
          throw new Error("Academy publication already exists but is revoked or unavailable; it cannot be reactivated.");
        }
        return (existing.rows[0] as { id: string }).id;
      });
    },

    async reviewAndPublish(input): Promise<PublishedModelKnowledgeResult> {
      validateInput({
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        userSubject: input.userSubject,
        modelId: input.modelId,
      });
      if (!isValidTenantId(input.insightId)) {
        throw new Error("Academy review requires a valid insight ID.");
      }
      if (typeof input.expectedClaim !== "string" || input.expectedClaim.trim().length < 1 || input.expectedClaim.length > 16_000) {
        throw new Error("Academy review requires the exact proposed claim displayed for reviewer approval.");
      }
      return withTransaction(async (client) => {
        const access = await findWorkspaceAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        if (!access || access.status !== "active") {
          throw new Error("An active workspace membership is required to review Academy knowledge.");
        }
        if (access.role === "viewer") {
          throw new Error("Viewer membership cannot review or publish Academy knowledge.");
        }

        const selected = await client.query(
          `SELECT
             insight.id,
             insight.tenant_id AS "tenantId",
             insight.workspace_id AS "workspaceId",
             insight.snapshot_id AS "snapshotId",
             insight.claim,
             insight.evidence,
             insight.confidence,
             insight.validation,
             insight.author_subject AS "authorId",
             insight.prior_insight_ids AS "priorInsightIds",
             snapshot.manifest AS "snapshotManifest",
             snapshot.checksum_sha256 AS "snapshotChecksum"
           FROM app.knowledge_insights AS insight
           JOIN app.knowledge_snapshots AS snapshot
             ON snapshot.tenant_id = insight.tenant_id
            AND snapshot.workspace_id = insight.workspace_id
            AND snapshot.id = insight.snapshot_id
           WHERE insight.tenant_id = $1::uuid
             AND insight.workspace_id = $2::uuid
             AND insight.id = $3::uuid
           FOR UPDATE OF insight`,
          [input.tenantId, input.workspaceId, input.insightId],
        );
        if (selected.rowCount !== 1) {
          throw new Error("The Academy insight was not found in the authorized workspace.");
        }
        const row = selected.rows[0] as ReviewableInsightRow;
        if (row.validation !== "proposed") {
          throw new Error("Only a proposed Academy insight can enter independent review.");
        }
        if (row.claim !== input.expectedClaim) {
          throw new Error("The Academy claim changed after reviewer approval; reload the insight and review the current version.");
        }
        if (row.authorId === input.userSubject) {
          throw new Error("Academy insights require a reviewer different from the original author.");
        }

        const evidence = parseReviewEvidence(row.evidence);
        const priorInsightIds = parsePriorInsightIds(row.priorInsightIds);
        const snapshot = parseSnapshotManifest(row.snapshotManifest);
        if (!evidence || !priorInsightIds || !snapshot) {
          throw new Error("The Academy insight evidence or source snapshot is malformed.");
        }
        if (
          snapshot.snapshotId !== row.snapshotId ||
          snapshot.tenantId !== input.tenantId ||
          snapshot.projectId !== input.workspaceId ||
          snapshot.checksumSha256 !== row.snapshotChecksum
        ) {
          throw new Error("The Academy source snapshot identity or checksum does not match its durable record.");
        }
        const verifiedAt = new Date().toISOString();
        const candidate: SynthesizedInsight = {
          id: row.id,
          tenantId: row.tenantId,
          projectId: row.workspaceId,
          inputSnapshotId: row.snapshotId,
          claim: row.claim,
          evidence,
          confidence: Number(row.confidence),
          validation: "validated",
          authorId: row.authorId,
          validatorId: input.userSubject,
          priorInsightIds,
        };
        const snapshotErrors = validateInsightAgainstSnapshot(candidate, snapshot);
        const evidenceAfterSnapshot = evidence.some((item) =>
          Date.parse(item.observedAt) > Date.parse(snapshot.createdAt)
        );
        if (
          !canPromoteInsight(candidate) ||
          snapshotErrors.length > 0 ||
          evidenceAfterSnapshot ||
          evidence.some((item) => Date.parse(item.observedAt) > Date.parse(verifiedAt))
        ) {
          throw new Error("The Academy insight failed independent evidence and provenance validation.");
        }

        const updated = await client.query(
          `UPDATE app.knowledge_insights
           SET validation = 'validated',
               validator_subject = $4,
               validated_at = $5::timestamptz
           WHERE tenant_id = $1::uuid
             AND workspace_id = $2::uuid
             AND id = $3::uuid
             AND validation = 'proposed'
             AND author_subject <> $4
           RETURNING id`,
          [input.tenantId, input.workspaceId, input.insightId, input.userSubject, verifiedAt],
        );
        if (updated.rowCount !== 1) {
          throw new Error("The Academy insight changed during independent review; retry against the current record.");
        }

        const inserted = await client.query(
          `INSERT INTO app.model_knowledge_publications (
             id, tenant_id, workspace_id, insight_id, target_model_id, published_by_subject
           ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6)
           RETURNING id`,
          [randomUUID(), input.tenantId, input.workspaceId, input.insightId, input.modelId, input.userSubject],
        );
        if (inserted.rowCount !== 1) {
          throw new Error("The validated Academy insight could not be published to its designated model.");
        }
        return {
          publicationId: (inserted.rows[0] as { id: string }).id,
          insightId: input.insightId,
          modelId: input.modelId,
          verifiedAt,
        };
      });
    },

    async revoke(input): Promise<string> {
      if (!isValidTenantId(input.tenantId) || !isValidTenantId(input.workspaceId) ||
          !isValidTenantId(input.publicationId)) {
        throw new Error("Academy revocation requires valid tenant, workspace, and publication IDs.");
      }
      if (
        typeof input.userSubject !== "string" || input.userSubject.length < 1 ||
        input.userSubject.length > 255 || /[\u0000-\u001f\u007f]/.test(input.userSubject)
      ) throw new Error("Academy revocation requires an authenticated user subject.");
      if (typeof input.reason !== "string" || input.reason.trim().length < 1 || input.reason.length > 1_000) {
        throw new Error("Academy revocation requires a reason between 1 and 1,000 characters.");
      }
      return withTransaction(async (client) => {
        const access = await findWorkspaceAccess(client, input.tenantId, input.workspaceId, input.userSubject);
        if (!access || access.status !== "active") {
          throw new Error("An active workspace membership is required to revoke Academy knowledge.");
        }
        if (access.role === "viewer") {
          throw new Error("Viewer membership cannot revoke Academy knowledge.");
        }
        const inserted = await client.query(
          `INSERT INTO app.model_knowledge_publication_revocations (
             id, tenant_id, workspace_id, publication_id, revoked_by_subject, reason
           ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6)
           ON CONFLICT (tenant_id, workspace_id, publication_id) DO NOTHING
           RETURNING id`,
          [randomUUID(), input.tenantId, input.workspaceId, input.publicationId, input.userSubject, input.reason.trim()],
        );
        if (inserted.rowCount === 1) return (inserted.rows[0] as { id: string }).id;
        const existing = await client.query(
          `SELECT id FROM app.model_knowledge_publication_revocations
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND publication_id = $3::uuid
           LIMIT 1`,
          [input.tenantId, input.workspaceId, input.publicationId],
        );
        if (existing.rowCount !== 1) {
          throw new Error("Academy publication was not found in the authorized workspace.");
        }
        return (existing.rows[0] as { id: string }).id;
      });
    },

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
