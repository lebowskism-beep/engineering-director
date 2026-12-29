import { isValidTenantId } from "../db/tenant-memberships.js";
import { findWorkspaceAccess } from "../db/workspaces.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import {
  validateProjectMemoryRecord,
  type MemorySensitivity,
  type ProjectMemoryRecord,
} from "./project-memory.js";

export type ProjectMemoryTransactionRunner = <T>(
  work: (client: DatabaseTransactionClient) => Promise<T>,
) => Promise<T>;

export interface AppendProjectMemoryInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  record: ProjectMemoryRecord;
}

export interface RetrieveProjectMemoryInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  allowedSensitivity: MemorySensitivity[];
  includeArchived?: boolean;
  limit?: number;
}

export interface ProjectMemoryStore {
  append(input: AppendProjectMemoryInput): Promise<ProjectMemoryRecord>;
  retrieve(input: RetrieveProjectMemoryInput): Promise<ProjectMemoryRecord[]>;
}

interface MemoryRow {
  id: string;
  tenantId: string;
  workspaceId: string;
  memoryKind: ProjectMemoryRecord["kind"];
  content: string;
  evidenceKind: ProjectMemoryRecord["evidenceKind"];
  sourceRef: string;
  sourceRevision: string | null;
  sensitivity: MemorySensitivity;
  status: ProjectMemoryRecord["status"];
  tokenEstimate: number;
  supersedesRecordId: string | null;
  observedAt: string | Date;
}

function mapMemoryRow(row: MemoryRow): ProjectMemoryRecord {
  const record: ProjectMemoryRecord = {
    id: row.id,
    tenantId: row.tenantId,
    // The current persistence schema scopes project memory to a workspace.
    // Until projects become a separate first-class entity, workspaceId is projectId.
    projectId: row.workspaceId,
    kind: row.memoryKind,
    content: row.content,
    evidenceKind: row.evidenceKind,
    sourceId: row.sourceRef,
    ...(row.sourceRevision ? { sourceRevision: row.sourceRevision } : {}),
    observedAt: new Date(row.observedAt).toISOString(),
    sensitivity: row.sensitivity,
    status: row.status,
    tokenEstimate: row.tokenEstimate,
    ...(row.supersedesRecordId ? { supersedesRecordId: row.supersedesRecordId } : {}),
  };
  if (validateProjectMemoryRecord(record).length > 0) {
    throw new Error("Project memory storage returned an invalid record.");
  }
  return record;
}

function validateScope(tenantId: string, workspaceId: string, userSubject: string): void {
  if (!isValidTenantId(tenantId) || !isValidTenantId(workspaceId)) {
    throw new Error("Project memory requires valid tenant and workspace IDs.");
  }
  if (
    typeof userSubject !== "string" ||
    userSubject.length < 1 ||
    userSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(userSubject)
  ) {
    throw new Error("Project memory requires a valid authenticated user subject.");
  }
}

export function createProjectMemoryStore(
  withTransaction: ProjectMemoryTransactionRunner,
): ProjectMemoryStore {
  return {
    async append(input): Promise<ProjectMemoryRecord> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      const record = input.record;
      if (
        record.tenantId !== input.tenantId ||
        record.projectId !== input.workspaceId ||
        !isValidTenantId(record.id) ||
        (record.supersedesRecordId !== undefined && !isValidTenantId(record.supersedesRecordId)) ||
        record.status !== "active" ||
        validateProjectMemoryRecord(record).length > 0
      ) {
        throw new Error("Project memory record is invalid or outside the authorized workspace.");
      }

      return withTransaction(async (client) => {
        const access = await findWorkspaceAccess(
          client,
          input.tenantId,
          input.workspaceId,
          input.userSubject,
        );
        if (!access || access.status !== "active") {
          throw new Error("An active workspace membership is required to write project memory.");
        }
        if (access.role === "viewer") {
          throw new Error("Viewer membership cannot write project memory.");
        }

        const inserted = await client.query(
          `INSERT INTO app.project_memory_records (
             id, tenant_id, workspace_id, memory_kind, content, evidence_kind,
             source_ref, source_revision, sensitivity, status, token_estimate,
             supersedes_record_id, observed_at, created_by_subject
           ) VALUES (
             $1::uuid, $2::uuid, $3::uuid, $4, $5, $6,
             $7, $8, $9, 'active', $10, $11::uuid, $12::timestamptz, $13
           )
           ON CONFLICT (tenant_id, workspace_id, id) DO NOTHING
           RETURNING id`,
          [
            record.id,
            input.tenantId,
            input.workspaceId,
            record.kind,
            record.content,
            record.evidenceKind,
            record.sourceId,
            record.sourceRevision ?? null,
            record.sensitivity,
            record.tokenEstimate,
            record.supersedesRecordId ?? null,
            record.observedAt,
            input.userSubject,
          ],
        );
        if (inserted.rowCount !== 1) {
          const existing = await client.query(
            `SELECT
               id,
               tenant_id AS "tenantId",
               workspace_id AS "workspaceId",
               memory_kind AS "memoryKind",
               content,
               evidence_kind AS "evidenceKind",
               source_ref AS "sourceRef",
               source_revision AS "sourceRevision",
               sensitivity,
               status,
               token_estimate AS "tokenEstimate",
               supersedes_record_id AS "supersedesRecordId",
               observed_at AS "observedAt",
               created_by_subject AS "createdBySubject"
             FROM app.project_memory_records
             WHERE tenant_id = $1::uuid
               AND workspace_id = $2::uuid
               AND id = $3::uuid
               AND created_by_subject = $4
             LIMIT 1`,
            [input.tenantId, input.workspaceId, record.id, input.userSubject],
          );
          if (existing.rowCount !== 1) {
            throw new Error("Project memory record ID already exists; append is immutable.");
          }
          const persisted = mapMemoryRow(existing.rows[0] as MemoryRow);
          const identical =
            persisted.kind === record.kind &&
            persisted.content === record.content &&
            persisted.evidenceKind === record.evidenceKind &&
            persisted.sourceId === record.sourceId &&
            persisted.sourceRevision === record.sourceRevision &&
            persisted.observedAt === new Date(record.observedAt).toISOString() &&
            persisted.sensitivity === record.sensitivity &&
            persisted.status === record.status &&
            persisted.tokenEstimate === record.tokenEstimate &&
            persisted.supersedesRecordId === record.supersedesRecordId;
          if (!identical) {
            throw new Error("Project memory record ID conflicts with different immutable content.");
          }
          return persisted;
        }
        return record;
      });
    },

    async retrieve(input): Promise<ProjectMemoryRecord[]> {
      validateScope(input.tenantId, input.workspaceId, input.userSubject);
      if (
        !Array.isArray(input.allowedSensitivity) ||
        input.allowedSensitivity.length === 0 ||
        input.allowedSensitivity.some((value) =>
          !["public", "project_confidential", "sensitive"].includes(value)
        )
      ) {
        return [];
      }
      const limit = input.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new RangeError("Project memory retrieval limit must be between 1 and 200.");
      }

      return withTransaction(async (client) => {
        const access = await findWorkspaceAccess(
          client,
          input.tenantId,
          input.workspaceId,
          input.userSubject,
        );
        if (!access || access.status !== "active") {
          throw new Error("An active workspace membership is required to read project memory.");
        }

        const statuses = input.includeArchived === true ? ["active", "archived"] : ["active"];
        const result = await client.query(
          `SELECT
             id,
             tenant_id AS "tenantId",
             workspace_id AS "workspaceId",
             memory_kind AS "memoryKind",
             content,
             evidence_kind AS "evidenceKind",
             source_ref AS "sourceRef",
             source_revision AS "sourceRevision",
             sensitivity,
             status,
             token_estimate AS "tokenEstimate",
             supersedes_record_id AS "supersedesRecordId",
             observed_at AS "observedAt"
           FROM app.project_memory_records
           WHERE tenant_id = $1::uuid
             AND workspace_id = $2::uuid
             AND sensitivity = ANY($3::text[])
             AND status = ANY($4::text[])
             AND (expires_at IS NULL OR expires_at > now())
           ORDER BY observed_at DESC, id ASC
           LIMIT $5`,
          [input.tenantId, input.workspaceId, input.allowedSensitivity, statuses, limit],
        );
        return result.rows.map((row) => mapMemoryRow(row as MemoryRow));
      });
    },
  };
}
