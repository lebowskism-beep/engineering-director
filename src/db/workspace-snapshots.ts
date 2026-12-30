import { randomUUID } from "node:crypto";
import { isValidTenantId } from "./tenant-memberships.js";
import { parseRepositoryTarget } from "../security/repository-target.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const BUCKET_NAME = "engineering-workspaces";
const STORAGE_PROVIDER = "neon_object_storage";
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SOURCE_COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const MAX_ARCHIVE_BYTES = 25_000_000;
const MAX_FILES = 400;

export interface CreateWorkspaceSnapshotIntentInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  repository: string;
  operationId: string;
  workspaceRevision: number;
  sourceCommit?: string | null;
  archiveSha256: string;
  manifestSha256: string;
  byteCount: number;
  fileCount: number;
}

export interface WorkspaceSnapshotRecord {
  id: string;
  tenantId: string;
  workspaceId: string;
  operationId: string;
  createdBySubject: string;
  workspaceRevision: number;
  sourceCommit: string | null;
  storageProvider: string;
  bucketName: string;
  objectKey: string;
  archiveSha256: string;
  manifestSha256: string;
  byteCount: number;
  fileCount: number;
  status: "pending" | "committed" | "needs_reconciliation" | "delete_pending" | "deleted";
}

export class WorkspaceSnapshotError extends Error {
  constructor(
    readonly code:
      | "invalid_input"
      | "not_authorized"
      | "workspace_not_found"
      | "workspace_changed"
      | "operation_not_ready"
      | "idempotency_conflict"
      | "snapshot_not_found"
      | "snapshot_state_conflict"
      | "object_integrity_mismatch",
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceSnapshotError";
  }
}

function validateSnapshotInput(input: CreateWorkspaceSnapshotIntentInput): void {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    !isValidTenantId(input.operationId) ||
    input.userSubject.length < 1 ||
    input.userSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.userSubject) ||
    !Number.isSafeInteger(input.workspaceRevision) ||
    input.workspaceRevision < 0 ||
    !SHA256_PATTERN.test(input.archiveSha256) ||
    !SHA256_PATTERN.test(input.manifestSha256) ||
    !Number.isSafeInteger(input.byteCount) ||
    input.byteCount < 1 ||
    input.byteCount > MAX_ARCHIVE_BYTES ||
    !Number.isSafeInteger(input.fileCount) ||
    input.fileCount < 1 ||
    input.fileCount > MAX_FILES ||
    (input.sourceCommit !== undefined &&
      input.sourceCommit !== null &&
      !SOURCE_COMMIT_PATTERN.test(input.sourceCommit))
  ) {
    throw new WorkspaceSnapshotError("invalid_input", "Workspace snapshot metadata is invalid.");
  }
}

function toRecord(row: Record<string, unknown>): WorkspaceSnapshotRecord {
  const workspaceRevision = Number(row.workspaceRevision);
  const byteCount = Number(row.byteCount);
  const fileCount = Number(row.fileCount);
  if (
    typeof row.id !== "string" ||
    typeof row.tenantId !== "string" ||
    typeof row.workspaceId !== "string" ||
    typeof row.operationId !== "string" ||
    typeof row.createdBySubject !== "string" ||
    !Number.isSafeInteger(workspaceRevision) ||
    !Number.isSafeInteger(byteCount) ||
    !Number.isSafeInteger(fileCount) ||
    typeof row.storageProvider !== "string" ||
    typeof row.bucketName !== "string" ||
    typeof row.objectKey !== "string" ||
    typeof row.archiveSha256 !== "string" ||
    !SHA256_PATTERN.test(row.archiveSha256) ||
    typeof row.manifestSha256 !== "string" ||
    !SHA256_PATTERN.test(row.manifestSha256) ||
    !(row.sourceCommit === null ||
      (typeof row.sourceCommit === "string" && SOURCE_COMMIT_PATTERN.test(row.sourceCommit))) ||
    !isValidTenantId(String(row.tenantId)) ||
    !isValidTenantId(String(row.workspaceId)) ||
    row.objectKey !== `tenants/${String(row.tenantId)}/workspaces/${String(row.workspaceId)}/snapshots/${row.archiveSha256}.snapshot.gz` ||
    byteCount < 1 || byteCount > MAX_ARCHIVE_BYTES ||
    fileCount < 1 || fileCount > MAX_FILES ||
    !["pending", "committed", "needs_reconciliation", "delete_pending", "deleted"].includes(String(row.status))
  ) {
    throw new Error("Workspace snapshot database record is invalid.");
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    workspaceId: row.workspaceId,
    operationId: row.operationId,
    createdBySubject: row.createdBySubject,
    workspaceRevision,
    sourceCommit: row.sourceCommit,
    storageProvider: row.storageProvider,
    bucketName: row.bucketName,
    objectKey: row.objectKey,
    archiveSha256: row.archiveSha256,
    manifestSha256: row.manifestSha256,
    byteCount,
    fileCount,
    status: row.status as WorkspaceSnapshotRecord["status"],
  };
}

const SNAPSHOT_COLUMNS = `
  id,
  tenant_id AS "tenantId",
  workspace_id AS "workspaceId",
  operation_id AS "operationId",
  created_by_subject AS "createdBySubject",
  workspace_revision::text AS "workspaceRevision",
  source_commit AS "sourceCommit",
  storage_provider AS "storageProvider",
  bucket_name AS "bucketName",
  object_key AS "objectKey",
  archive_sha256 AS "archiveSha256",
  manifest_sha256 AS "manifestSha256",
  byte_count::text AS "byteCount",
  file_count AS "fileCount",
  status
`;

const QUALIFIED_SNAPSHOT_COLUMNS = `
  snapshot.id,
  snapshot.tenant_id AS "tenantId",
  snapshot.workspace_id AS "workspaceId",
  snapshot.operation_id AS "operationId",
  snapshot.created_by_subject AS "createdBySubject",
  snapshot.workspace_revision::text AS "workspaceRevision",
  snapshot.source_commit AS "sourceCommit",
  snapshot.storage_provider AS "storageProvider",
  snapshot.bucket_name AS "bucketName",
  snapshot.object_key AS "objectKey",
  snapshot.archive_sha256 AS "archiveSha256",
  snapshot.manifest_sha256 AS "manifestSha256",
  snapshot.byte_count::text AS "byteCount",
  snapshot.file_count AS "fileCount",
  snapshot.status
`;

/**
 * Creates the durable intent before any object-storage side effect.
 * Call inside the corresponding authenticated transaction after the operation claim is durable.
 * The object key is generated server-side from verified tenant/workspace IDs
 * and the archive digest; caller-supplied storage locations are never accepted.
 */
export async function createWorkspaceSnapshotIntent(
  client: DatabaseTransactionClient,
  input: CreateWorkspaceSnapshotIntentInput,
): Promise<WorkspaceSnapshotRecord> {
  validateSnapshotInput(input);

  let canonicalRepository: string;
  try {
    canonicalRepository = parseRepositoryTarget(input.repository).canonical;
  } catch {
    throw new WorkspaceSnapshotError("invalid_input", "The workspace snapshot repository is invalid.");
  }

  const workspaceResult = await client.query(
    `SELECT workspace.revision::text AS revision,
            workspace.repository_url AS "repositoryUrl",
            workspace.repository_commit AS "repositoryCommit",
            workspace.active_operation_id AS "activeOperationId",
            (workspace.lease_expires_at > now()) AS "leaseValid",
            workspace.status,
            membership.role
     FROM app.workspaces AS workspace
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = workspace.tenant_id
     INNER JOIN app.tenants AS tenant
       ON tenant.id = workspace.tenant_id
     WHERE workspace.tenant_id = $1::uuid
       AND workspace.id = $2::uuid
       AND membership.user_subject = $3
       AND membership.status = 'active'
       AND tenant.status = 'active'
     FOR UPDATE OF workspace, membership, tenant`,
    [input.tenantId, input.workspaceId, input.userSubject],
  );
  const workspace = workspaceResult.rows[0] as Record<string, unknown> | undefined;
  if (!workspace) {
    throw new WorkspaceSnapshotError("workspace_not_found", "The selected workspace is not available.");
  }
  if (workspace.status !== "active" || workspace.role === "viewer") {
    throw new WorkspaceSnapshotError("not_authorized", "An active workspace member with write access is required.");
  }
  if (workspace.activeOperationId !== input.operationId || workspace.leaseValid !== true) {
    throw new WorkspaceSnapshotError("operation_not_ready", "The snapshot operation no longer owns the active workspace lease.");
  }
  let registeredRepository: string;
  try {
    registeredRepository = parseRepositoryTarget(String(workspace.repositoryUrl)).canonical;
  } catch {
    throw new WorkspaceSnapshotError("workspace_not_found", "The registered workspace repository is invalid.");
  }
  if (
    registeredRepository !== canonicalRepository ||
    Number(workspace.revision) !== input.workspaceRevision
  ) {
    throw new WorkspaceSnapshotError("workspace_changed", "The workspace source or revision changed before the snapshot was reserved.");
  }

  const operationResult = await client.query(
    `SELECT status, kind, initiated_by_subject AS "initiatedBySubject"
     FROM app.operations
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, input.operationId],
  );
  const operation = operationResult.rows[0] as Record<string, unknown> | undefined;
  if (
    !operation ||
    operation.status !== "running" ||
    operation.kind !== "workspace_snapshot" ||
    operation.initiatedBySubject !== input.userSubject
  ) {
    throw new WorkspaceSnapshotError("operation_not_ready", "A running, approved workspace snapshot operation is required.");
  }

  const objectKey =
    `tenants/${input.tenantId}/workspaces/${input.workspaceId}/snapshots/${input.archiveSha256}.snapshot.gz`;
  const existingResult = await client.query(
    `SELECT ${SNAPSHOT_COLUMNS}
     FROM app.workspace_snapshots
     WHERE tenant_id = $1::uuid AND operation_id = $2::uuid
     FOR UPDATE`,
    [input.tenantId, input.operationId],
  );
  const existingRow = existingResult.rows[0] as Record<string, unknown> | undefined;
  if (existingRow) {
    const existing = toRecord(existingRow);
    if (
      existing.status === "deleted" ||
      existing.workspaceId !== input.workspaceId ||
      existing.createdBySubject !== input.userSubject ||
      existing.workspaceRevision !== input.workspaceRevision ||
      existing.sourceCommit !== (input.sourceCommit ?? null) ||
      existing.objectKey !== objectKey ||
      existing.archiveSha256 !== input.archiveSha256 ||
      existing.manifestSha256 !== input.manifestSha256 ||
      existing.byteCount !== input.byteCount ||
      existing.fileCount !== input.fileCount
    ) {
      throw new WorkspaceSnapshotError("idempotency_conflict", "The snapshot operation was already reserved with different content.");
    }
    return existing;
  }

  const snapshotId = randomUUID();
  const inserted = await client.query(
    `INSERT INTO app.workspace_snapshots (
       id, tenant_id, workspace_id, operation_id, created_by_subject,
       workspace_revision, source_commit, storage_provider, bucket_name,
       object_key, archive_sha256, manifest_sha256, byte_count, file_count,
       status
     ) VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
       $6, $7, $8, $9, $10, $11, $12, $13, $14, 'pending'
     )
     RETURNING ${SNAPSHOT_COLUMNS}`,
    [
      snapshotId,
      input.tenantId,
      input.workspaceId,
      input.operationId,
      input.userSubject,
      input.workspaceRevision,
      input.sourceCommit ?? null,
      STORAGE_PROVIDER,
      BUCKET_NAME,
      objectKey,
      input.archiveSha256,
      input.manifestSha256,
      input.byteCount,
      input.fileCount,
    ],
  );
  const row = inserted.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new Error("Workspace snapshot intent could not be persisted.");
  }

  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, operation_id, event_type, details
     ) VALUES (
       $1::uuid, $2, $3::uuid, $4::uuid, 'workspace.snapshot.pending',
       jsonb_build_object('snapshotId', $5::uuid, 'workspaceRevision', $6, 'archiveSha256', $7)
     )`,
    [
      input.tenantId,
      input.userSubject,
      input.workspaceId,
      input.operationId,
      snapshotId,
      input.workspaceRevision,
      input.archiveSha256,
    ],
  );

  return toRecord(row);
}

/**
 * Commits metadata only after the caller has independently downloaded the
 * uploaded object and verified its byte count and SHA-256 digest.
 */
export async function commitWorkspaceSnapshot(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    userSubject: string;
    snapshotId: string;
    verifiedArchiveSha256: string;
    verifiedByteCount: number;
  },
): Promise<{ snapshot: WorkspaceSnapshotRecord; isLatestCheckpoint: boolean }> {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    !isValidTenantId(input.snapshotId) ||
    input.userSubject.length < 1 ||
    input.userSubject.length > 255 ||
    /[\x00-\x1f\x7f]/.test(input.userSubject) ||
    !SHA256_PATTERN.test(input.verifiedArchiveSha256) ||
    !Number.isSafeInteger(input.verifiedByteCount) ||
    input.verifiedByteCount < 1 ||
    input.verifiedByteCount > MAX_ARCHIVE_BYTES
  ) {
    throw new WorkspaceSnapshotError("invalid_input", "Workspace snapshot commit metadata is invalid.");
  }

  const result = await client.query(
    `SELECT ${QUALIFIED_SNAPSHOT_COLUMNS},
            workspace.revision::text AS "currentWorkspaceRevision",
            workspace.last_checkpoint_id AS "lastCheckpointId",
            workspace.active_operation_id AS "activeOperationId",
            (workspace.lease_expires_at > now()) AS "leaseValid",
            workspace.status AS "workspaceStatus",
            membership.role AS "memberRole",
            operation.status AS "operationStatus",
            operation.initiated_by_subject AS "operationInitiatedBySubject"
     FROM app.workspace_snapshots AS snapshot
     INNER JOIN app.workspaces AS workspace
       ON workspace.tenant_id = snapshot.tenant_id
      AND workspace.id = snapshot.workspace_id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = snapshot.tenant_id
      AND membership.user_subject = $4
     INNER JOIN app.operations AS operation
       ON operation.tenant_id = snapshot.tenant_id
      AND operation.workspace_id = snapshot.workspace_id
      AND operation.id = snapshot.operation_id
     INNER JOIN app.tenants AS tenant
       ON tenant.id = snapshot.tenant_id
     WHERE snapshot.tenant_id = $1::uuid
       AND snapshot.workspace_id = $2::uuid
       AND snapshot.id = $3::uuid
       AND membership.status = 'active'
       AND tenant.status = 'active'
     FOR UPDATE OF snapshot, workspace, membership, tenant`,
    [input.tenantId, input.workspaceId, input.snapshotId, input.userSubject],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new WorkspaceSnapshotError("snapshot_not_found", "The workspace snapshot is not available.");
  }
  if (
    row.memberRole === "viewer" ||
    row.workspaceStatus !== "active" ||
    row.createdBySubject !== input.userSubject ||
    row.operationInitiatedBySubject !== input.userSubject
  ) {
    throw new WorkspaceSnapshotError("not_authorized", "An active workspace member with write access is required.");
  }
  const snapshot = toRecord(row);
  if (
    row.operationStatus !== "running" ||
    row.activeOperationId !== snapshot.operationId ||
    row.leaseValid !== true
  ) {
    throw new WorkspaceSnapshotError("operation_not_ready", "The snapshot operation no longer owns the active workspace lease.");
  }
  if (
    snapshot.archiveSha256 !== input.verifiedArchiveSha256 ||
    snapshot.byteCount !== input.verifiedByteCount
  ) {
    throw new WorkspaceSnapshotError("object_integrity_mismatch", "The uploaded workspace archive failed its integrity check.");
  }
  if (snapshot.status === "committed") {
    return {
      snapshot,
      isLatestCheckpoint: row.lastCheckpointId === snapshot.id,
    };
  }
  if (snapshot.status !== "pending" && snapshot.status !== "needs_reconciliation") {
    throw new WorkspaceSnapshotError("snapshot_state_conflict", "The workspace snapshot cannot be committed from its current state.");
  }

  const committed = await client.query(
    `UPDATE app.workspace_snapshots
     SET status = 'committed',
         committed_at = COALESCE(committed_at, now()),
         updated_at = now(),
         error_code = NULL
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
       AND status IN ('pending', 'needs_reconciliation')
     RETURNING ${SNAPSHOT_COLUMNS}`,
    [input.tenantId, input.workspaceId, input.snapshotId],
  );
  const committedRow = committed.rows[0] as Record<string, unknown> | undefined;
  if (!committedRow) {
    throw new WorkspaceSnapshotError("snapshot_state_conflict", "The workspace snapshot changed before commit.");
  }

  const checkpoint = await client.query(
    `UPDATE app.workspaces
     SET last_checkpoint_id = $3::uuid, updated_at = now()
     WHERE tenant_id = $1::uuid
       AND id = $2::uuid
       AND status = 'active'
       AND revision = $4::bigint
     RETURNING id`,
    [input.tenantId, input.workspaceId, input.snapshotId, snapshot.workspaceRevision],
  );
  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, operation_id, event_type, details
     ) VALUES (
       $1::uuid, $2, $3::uuid, $4::uuid, 'workspace.snapshot.committed',
       jsonb_build_object('snapshotId', $5::uuid, 'workspaceRevision', $6, 'archiveSha256', $7)
     )`,
    [
      input.tenantId,
      input.userSubject,
      input.workspaceId,
      snapshot.operationId,
      snapshot.id,
      snapshot.workspaceRevision,
      snapshot.archiveSha256,
    ],
  );

  return {
    snapshot: toRecord(committedRow),
    isLatestCheckpoint: checkpoint.rowCount === 1,
  };
}

export async function markWorkspaceSnapshotNeedsReconciliation(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; userSubject: string; snapshotId: string; errorCode: string },
): Promise<void> {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    !isValidTenantId(input.snapshotId) ||
    input.userSubject.length < 1 ||
    input.userSubject.length > 255 ||
    /[\x00-\x1f\x7f]/.test(input.userSubject) ||
    !/^[a-z0-9_]{1,100}$/.test(input.errorCode)
  ) {
    throw new WorkspaceSnapshotError("invalid_input", "Workspace snapshot reconciliation metadata is invalid.");
  }
  const updated = await client.query(
    `UPDATE app.workspace_snapshots AS snapshot
     SET status = 'needs_reconciliation',
         error_code = $5,
         updated_at = now()
     FROM app.tenant_memberships AS membership
     INNER JOIN app.tenants AS tenant
       ON tenant.id = membership.tenant_id
     WHERE snapshot.tenant_id = $1::uuid
       AND snapshot.workspace_id = $2::uuid
       AND snapshot.id = $3::uuid
       AND snapshot.created_by_subject = $4
       AND snapshot.status = 'pending'
       AND membership.tenant_id = snapshot.tenant_id
       AND membership.user_subject = $4
       AND membership.status = 'active'
       AND tenant.status = 'active'
     RETURNING snapshot.id`,
    [input.tenantId, input.workspaceId, input.snapshotId, input.userSubject, input.errorCode],
  );
  if (updated.rowCount !== 1) {
    throw new WorkspaceSnapshotError("snapshot_state_conflict", "The pending workspace snapshot could not be moved to reconciliation.");
  }
  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details
     ) VALUES (
       $1::uuid, $2, $3::uuid, 'workspace.snapshot.needs_reconciliation',
       jsonb_build_object('snapshotId', $4::uuid, 'errorCode', $5)
     )`,
    [input.tenantId, input.userSubject, input.workspaceId, input.snapshotId, input.errorCode],
  );
}


export async function getLatestCommittedWorkspaceSnapshot(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    userSubject: string;
    expectedOperationId?: string;
  },
): Promise<{
  snapshot: WorkspaceSnapshotRecord;
  repository: string;
  currentWorkspaceRevision: number;
}> {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    (input.expectedOperationId !== undefined && !isValidTenantId(input.expectedOperationId)) ||
    input.userSubject.length < 1 ||
    input.userSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.userSubject)
  ) {
    throw new WorkspaceSnapshotError("invalid_input", "Workspace checkpoint lookup input is invalid.");
  }

  const result = await client.query(
    `SELECT ${QUALIFIED_SNAPSHOT_COLUMNS},
            workspace.repository_url AS repository,
            workspace.revision::text AS "currentWorkspaceRevision",
            workspace.active_operation_id AS "activeOperationId",
            CASE WHEN workspace.active_operation_id IS NULL
              THEN NULL ELSE (workspace.lease_expires_at > now()) END AS "leaseValid",
            workspace.status AS "workspaceStatus",
            membership.role AS "memberRole"
     FROM app.workspaces AS workspace
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = workspace.tenant_id
      AND membership.user_subject = $3
     INNER JOIN app.tenants AS tenant
       ON tenant.id = workspace.tenant_id
     LEFT JOIN app.workspace_snapshots AS snapshot
       ON snapshot.tenant_id = workspace.tenant_id
      AND snapshot.workspace_id = workspace.id
      AND snapshot.id = workspace.last_checkpoint_id
      AND snapshot.status = 'committed'
     WHERE workspace.tenant_id = $1::uuid
       AND workspace.id = $2::uuid
       AND workspace.status = 'active'
       AND membership.status = 'active'
       AND tenant.status = 'active'
     FOR SHARE OF workspace, membership, tenant`,
    [input.tenantId, input.workspaceId, input.userSubject],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new WorkspaceSnapshotError("workspace_not_found", "The selected workspace is not available.");
  }
  if (row.memberRole === "viewer") {
    throw new WorkspaceSnapshotError("not_authorized", "An active workspace member with write access is required to restore a checkpoint.");
  }
  const activeOperationId =
    typeof row.activeOperationId === "string" ? row.activeOperationId : null;
  if (input.expectedOperationId === undefined && activeOperationId !== null) {
    throw new WorkspaceSnapshotError("snapshot_state_conflict", "Another workspace operation is active.");
  }
  if (
    input.expectedOperationId !== undefined &&
    (activeOperationId !== input.expectedOperationId || row.leaseValid !== true)
  ) {
    throw new WorkspaceSnapshotError("snapshot_state_conflict", "The restore operation no longer owns the workspace lease.");
  }
  if (typeof row.id !== "string") {
    throw new WorkspaceSnapshotError("snapshot_not_found", "This workspace has no committed checkpoint.");
  }

  let repository: string;
  try {
    repository = parseRepositoryTarget(String(row.repository)).canonical;
  } catch {
    throw new WorkspaceSnapshotError("workspace_not_found", "The registered workspace repository is invalid.");
  }
  const snapshot = toRecord(row);
  if (snapshot.workspaceId !== input.workspaceId || snapshot.tenantId !== input.tenantId) {
    throw new Error("Workspace checkpoint ownership does not match its database scope.");
  }
  const currentWorkspaceRevision = Number(row.currentWorkspaceRevision);
  if (!Number.isSafeInteger(currentWorkspaceRevision) || currentWorkspaceRevision < 0) {
    throw new Error("The current workspace revision is invalid.");
  }
  return { snapshot, repository, currentWorkspaceRevision };
}


/** Resolves one exact committed checkpoint for a paired worker; never follows latest_checkpoint_id. */
export async function getCommittedWorkspaceSnapshotById(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    snapshotId: string;
    userSubject: string;
  },
): Promise<{
  snapshot: WorkspaceSnapshotRecord;
  repository: string;
  currentWorkspaceRevision: number;
}> {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    !isValidTenantId(input.snapshotId) ||
    input.userSubject.length < 1 ||
    input.userSubject.length > 255 ||
    /[\\u0000-\\u001f\\u007f]/.test(input.userSubject)
  ) {
    throw new WorkspaceSnapshotError("invalid_input", "Worker snapshot lookup input is invalid.");
  }

  const result = await client.query(
    `SELECT ${QUALIFIED_SNAPSHOT_COLUMNS},
            workspace.repository_url AS repository,
            workspace.revision::text AS "currentWorkspaceRevision",
            membership.role AS "memberRole"
     FROM app.workspace_snapshots AS snapshot
     INNER JOIN app.workspaces AS workspace
       ON workspace.tenant_id = snapshot.tenant_id
      AND workspace.id = snapshot.workspace_id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = workspace.tenant_id
      AND membership.user_subject = $4
     INNER JOIN app.tenants AS tenant
       ON tenant.id = workspace.tenant_id
     WHERE snapshot.tenant_id = $1::uuid
       AND snapshot.workspace_id = $2::uuid
       AND snapshot.id = $3::uuid
       AND snapshot.status = 'committed'
       AND workspace.status = 'active'
       AND membership.status = 'active'
       AND tenant.status = 'active'
     FOR SHARE OF snapshot, workspace, membership, tenant`,
    [input.tenantId, input.workspaceId, input.snapshotId, input.userSubject],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new WorkspaceSnapshotError("snapshot_not_found", "The exact committed worker snapshot is not available.");
  }
  if (row.memberRole === "viewer") {
    throw new WorkspaceSnapshotError("not_authorized", "An active workspace member with write access is required for worker snapshot retrieval.");
  }

  let repository: string;
  try {
    repository = parseRepositoryTarget(String(row.repository)).canonical;
  } catch {
    throw new WorkspaceSnapshotError("workspace_not_found", "The registered workspace repository is invalid.");
  }
  const snapshot = toRecord(row);
  if (
    snapshot.id !== input.snapshotId ||
    snapshot.workspaceId !== input.workspaceId ||
    snapshot.tenantId !== input.tenantId ||
    snapshot.status !== "committed"
  ) {
    throw new Error("Worker snapshot ownership or lifecycle state does not match its database scope.");
  }
  const currentWorkspaceRevision = Number(row.currentWorkspaceRevision);
  if (!Number.isSafeInteger(currentWorkspaceRevision) || currentWorkspaceRevision < 0) {
    throw new Error("The current workspace revision is invalid.");
  }
  return { snapshot, repository, currentWorkspaceRevision };
}
