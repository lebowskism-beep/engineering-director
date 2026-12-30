import { randomUUID } from "node:crypto";
import {
  ArtifactValidationEvidenceSchema,
  MAX_PROJECT_ARTIFACT_BYTES,
  createProjectArtifactObjectKey,
  validateProjectArtifactManifest,
  type ProjectArtifactManifest,
} from "../artifacts/project-artifact-contract.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

export class ProjectArtifactRepositoryError extends Error {
  constructor(
    readonly code: "invalid_input" | "project_run_not_found" | "artifact_not_found" | "upload_state_conflict",
    message: string,
  ) {
    super(message);
    this.name = "ProjectArtifactRepositoryError";
  }
}

export interface CreateProjectArtifactUploadInput {
  tenantId: string;
  workspaceId: string;
  orchestrationId: string;
  taskId?: string | null;
  artifactName: string;
  filename: string;
  mediaType: string;
  byteSize: number;
  sha256: string;
  sourceCommit?: string | null;
  sourceSnapshotSha256?: string | null;
  producingLane: ProjectArtifactManifest["producingLane"];
  validation: ProjectArtifactManifest["validation"];
  createdBySubject: string;
}

const RETURNING_COLUMNS = `
  id::text AS "artifactId",
  tenant_id::text AS "tenantId",
  workspace_id::text AS "workspaceId",
  orchestration_id::text AS "orchestrationId",
  task_id::text AS "taskId",
  artifact_name AS "artifactName",
  version,
  filename,
  media_type AS "mediaType",
  byte_size::text AS "byteSize",
  sha256,
  storage_provider AS "storageProvider",
  storage_bucket AS "storageBucket",
  storage_object_key AS "storageObjectKey",
  source_commit AS "sourceCommit",
  source_snapshot_sha256 AS "sourceSnapshotSha256",
  producing_lane AS "producingLane",
  validation_evidence AS validation,
  acceptance_status AS "acceptanceStatus",
  acceptance_note AS "acceptanceNote",
  accepted_by_subject AS "acceptedBySubject",
  accepted_at::text AS "acceptedAt",
  created_at::text AS "createdAt",
  storage_status AS "storageStatus"
`;

function validateCreateInput(input: CreateProjectArtifactUploadInput): void {
  if (
    !UUID.test(input.tenantId) || !UUID.test(input.workspaceId) ||
    !UUID.test(input.orchestrationId) ||
    (input.taskId !== undefined && input.taskId !== null && !UUID.test(input.taskId)) ||
    !Number.isSafeInteger(input.byteSize) || input.byteSize < 1 ||
    input.byteSize > MAX_PROJECT_ARTIFACT_BYTES ||
    !SHA256.test(input.sha256) ||
    (input.sourceCommit !== undefined && input.sourceCommit !== null && !COMMIT.test(input.sourceCommit)) ||
    (input.sourceSnapshotSha256 !== undefined && input.sourceSnapshotSha256 !== null && !SHA256.test(input.sourceSnapshotSha256)) ||
    input.createdBySubject.length < 1 || input.createdBySubject.length > 255
  ) {
    throw new ProjectArtifactRepositoryError("invalid_input", "Project artifact metadata is invalid.");
  }
  ArtifactValidationEvidenceSchema.array().max(100).parse(input.validation);
  // Reuse the strict public manifest validator for filename, media type,
  // artifact-name, lane, and all evidence/acceptance invariants.
  const validationArtifactId = randomUUID();
  validateProjectArtifactManifest({
    schemaVersion: 1,
    artifactId: validationArtifactId,
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    orchestrationId: input.orchestrationId,
    taskId: input.taskId ?? null,
    artifactName: input.artifactName,
    version: 1,
    filename: input.filename,
    mediaType: input.mediaType,
    byteSize: input.byteSize,
    sha256: input.sha256,
    storage: {
      provider: "neon_object_storage",
      bucket: "engineering-workspaces",
      objectKey: createProjectArtifactObjectKey({
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        orchestrationId: input.orchestrationId,
        artifactId: validationArtifactId,
        version: 1,
        sha256: input.sha256,
      }),
    },
    sourceCommit: input.sourceCommit ?? null,
    sourceSnapshotSha256: input.sourceSnapshotSha256 ?? null,
    producingLane: input.producingLane,
    validation: input.validation,
    acceptanceStatus: "pending",
    acceptanceNote: null,
    acceptedBySubject: null,
    acceptedAt: null,
    createdAt: new Date().toISOString(),
  });
}

function toManifest(row: Record<string, unknown>): ProjectArtifactManifest {
  const version = Number(row.version);
  const byteSize = Number(row.byteSize);
  if (
    typeof row.artifactId !== "string" || typeof row.tenantId !== "string" ||
    typeof row.workspaceId !== "string" || typeof row.orchestrationId !== "string" ||
    !(row.taskId === null || typeof row.taskId === "string") ||
    typeof row.artifactName !== "string" || !Number.isSafeInteger(version) ||
    typeof row.filename !== "string" || typeof row.mediaType !== "string" ||
    !Number.isSafeInteger(byteSize) || typeof row.sha256 !== "string" ||
    typeof row.storageProvider !== "string" || typeof row.storageBucket !== "string" ||
    typeof row.storageObjectKey !== "string" ||
    !(row.sourceCommit === null || typeof row.sourceCommit === "string") ||
    !(row.sourceSnapshotSha256 === null || typeof row.sourceSnapshotSha256 === "string") ||
    typeof row.producingLane !== "string" || !Array.isArray(row.validation) ||
    typeof row.acceptanceStatus !== "string" ||
    !(row.acceptanceNote === null || typeof row.acceptanceNote === "string") ||
    !(row.acceptedBySubject === null || typeof row.acceptedBySubject === "string") ||
    !(row.acceptedAt === null || typeof row.acceptedAt === "string") ||
    typeof row.createdAt !== "string"
  ) {
    throw new Error("Project artifact database record is malformed.");
  }
  const manifest = validateProjectArtifactManifest({
    schemaVersion: 1,
    artifactId: row.artifactId,
    tenantId: row.tenantId,
    workspaceId: row.workspaceId,
    orchestrationId: row.orchestrationId,
    taskId: row.taskId,
    artifactName: row.artifactName,
    version,
    filename: row.filename,
    mediaType: row.mediaType,
    byteSize,
    sha256: row.sha256,
    storage: {
      provider: row.storageProvider,
      bucket: row.storageBucket,
      objectKey: row.storageObjectKey,
    },
    sourceCommit: row.sourceCommit,
    sourceSnapshotSha256: row.sourceSnapshotSha256,
    producingLane: row.producingLane,
    validation: row.validation,
    acceptanceStatus: row.acceptanceStatus,
    acceptanceNote: row.acceptanceNote,
    acceptedBySubject: row.acceptedBySubject,
    acceptedAt: row.acceptedAt,
    createdAt: new Date(row.createdAt).toISOString(),
  });
  if (row.storageStatus !== "available") {
    throw new Error("Project artifact is not finalized for delivery.");
  }
  return manifest;
}

/** Reserves a monotonically versioned artifact record before object storage I/O. */
export async function createProjectArtifactUploadIntent(
  client: DatabaseTransactionClient,
  input: CreateProjectArtifactUploadInput,
): Promise<ProjectArtifactManifest> {
  validateCreateInput(input);
  const lockKey = [
    input.tenantId, input.workspaceId, input.orchestrationId, input.artifactName,
  ].join(":");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);

  const run = await client.query(
    `SELECT 1 FROM app.agent_orchestrations
     WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid AND id=$3::uuid
       AND project_name IS NOT NULL
     FOR SHARE`,
    [input.tenantId, input.workspaceId, input.orchestrationId],
  );
  if (run.rows.length !== 1) {
    throw new ProjectArtifactRepositoryError("project_run_not_found", "The durable project run was not found.");
  }

  const versionResult = await client.query(
    `SELECT COALESCE(MAX(version),0)::integer AS version
     FROM app.project_artifacts
     WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid
       AND orchestration_id=$3::uuid AND artifact_name=$4`,
    [input.tenantId, input.workspaceId, input.orchestrationId, input.artifactName],
  );
  const currentVersion = Number((versionResult.rows[0] as Record<string, unknown> | undefined)?.version ?? 0);
  if (!Number.isSafeInteger(currentVersion) || currentVersion < 0 || currentVersion >= 2_147_483_647) {
    throw new Error("Project artifact version sequence is invalid or exhausted.");
  }
  const version = currentVersion + 1;
  const artifactId = randomUUID();
  const objectKey = createProjectArtifactObjectKey({
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    orchestrationId: input.orchestrationId,
    artifactId,
    version,
    sha256: input.sha256,
  });
  const inserted = await client.query(
    `INSERT INTO app.project_artifacts (
       id,tenant_id,workspace_id,orchestration_id,task_id,artifact_name,version,
       filename,media_type,byte_size,sha256,storage_provider,storage_bucket,storage_object_key,
       source_commit,source_snapshot_sha256,producing_lane,validation_evidence,
       acceptance_status,created_by_subject,storage_status
     ) VALUES (
       $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,$7,
       $8,$9,$10,$11,'neon_object_storage','engineering-workspaces',$12,
       $13,$14,$15,$16::jsonb,'pending',$17,'uploading'
     )
     RETURNING ${RETURNING_COLUMNS}`,
    [
      artifactId,input.tenantId,input.workspaceId,input.orchestrationId,input.taskId ?? null,
      input.artifactName,version,input.filename,input.mediaType,input.byteSize,input.sha256,
      objectKey,input.sourceCommit ?? null,input.sourceSnapshotSha256 ?? null,
      input.producingLane,JSON.stringify(input.validation),input.createdBySubject,
    ],
  );
  const row = inserted.rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new Error("Project artifact reservation did not return a record.");
  // Reservation rows are deliberately not returned as deliverable manifests.
  return {
    ...validateProjectArtifactManifest({
      schemaVersion: 1,
      artifactId: row.artifactId,
      tenantId: row.tenantId,
      workspaceId: row.workspaceId,
      orchestrationId: row.orchestrationId,
      taskId: row.taskId,
      artifactName: row.artifactName,
      version: Number(row.version),
      filename: row.filename,
      mediaType: row.mediaType,
      byteSize: Number(row.byteSize),
      sha256: row.sha256,
      storage: { provider: row.storageProvider, bucket: row.storageBucket, objectKey: row.storageObjectKey },
      sourceCommit: row.sourceCommit,
      sourceSnapshotSha256: row.sourceSnapshotSha256,
      producingLane: row.producingLane,
      validation: row.validation,
      acceptanceStatus: row.acceptanceStatus,
      acceptanceNote: row.acceptanceNote,
      acceptedBySubject: row.acceptedBySubject,
      acceptedAt: row.acceptedAt,
      createdAt: new Date(String(row.createdAt)).toISOString(),
    }),
  };
}

export async function finalizeProjectArtifactUpload(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; artifactId: string; userSubject: string },
): Promise<void> {
  const result = await client.query(
    `UPDATE app.project_artifacts
     SET storage_status='available'
     WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid AND id=$3::uuid
       AND created_by_subject=$4 AND storage_status='uploading'
     RETURNING id`,
    [input.tenantId,input.workspaceId,input.artifactId,input.userSubject],
  );
  if (result.rows.length !== 1) {
    throw new ProjectArtifactRepositoryError("upload_state_conflict", "The artifact upload could not be finalized.");
  }
}

export async function listProjectArtifacts(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; orchestrationId: string; limit?: number },
): Promise<ProjectArtifactManifest[]> {
  const limit = input.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("Artifact list limit is invalid.");
  const result = await client.query(
    `SELECT ${RETURNING_COLUMNS} FROM app.project_artifacts
     WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid AND orchestration_id=$3::uuid
       AND storage_status='available'
     ORDER BY created_at DESC,id DESC LIMIT $4`,
    [input.tenantId,input.workspaceId,input.orchestrationId,limit],
  );
  return result.rows.map((row) => toManifest(row as Record<string, unknown>));
}

export async function getProjectArtifact(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; orchestrationId: string; artifactId: string },
): Promise<ProjectArtifactManifest | null> {
  const result = await client.query(
    `SELECT ${RETURNING_COLUMNS} FROM app.project_artifacts
     WHERE tenant_id=$1::uuid AND workspace_id=$2::uuid
       AND orchestration_id=$3::uuid AND id=$4::uuid
       AND storage_status='available'`,
    [input.tenantId,input.workspaceId,input.orchestrationId,input.artifactId],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  return row ? toManifest(row) : null;
}
