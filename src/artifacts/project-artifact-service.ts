import { createHash } from "node:crypto";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import {
  createProjectArtifactUploadIntent,
  finalizeProjectArtifactUpload,
  getProjectArtifact,
  listProjectArtifacts,
  type CreateProjectArtifactUploadInput,
} from "../db/project-artifacts.js";
import { withAuthenticatedWorkspaceTransaction } from "../db/workspace-transaction.js";
import {
  MAX_PROJECT_ARTIFACT_BYTES,
  validateProjectArtifactManifest,
  type ProjectArtifactManifest,
} from "./project-artifact-contract.js";
import { createNeonObjectStorage, getNeonObjectStorageConfig } from "../storage/neon-object-storage.js";
import type { WorkspaceArtifactObjectStorage } from "../storage/workspace-object-storage.js";

type Scope = { tenantId: string; workspaceId: string; userSubject: string };
type TransactionRunner = <T>(scope: Scope, work: (client: DatabaseTransactionClient) => Promise<T>) => Promise<T>;

interface ArtifactRepository {
  reserve: typeof createProjectArtifactUploadIntent;
  finalize: typeof finalizeProjectArtifactUpload;
  list: typeof listProjectArtifacts;
  get: typeof getProjectArtifact;
}

export interface ProjectArtifactServiceDependencies {
  withTransaction: TransactionRunner;
  repository: ArtifactRepository;
  storage: WorkspaceArtifactObjectStorage;
}

export interface UploadProjectArtifactInput extends Omit<CreateProjectArtifactUploadInput,
  "tenantId" | "workspaceId" | "byteSize" | "sha256" | "createdBySubject"> {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  body: Buffer;
  signal?: AbortSignal;
}

export class ProjectArtifactForbiddenError extends Error {
  constructor() {
    super("An active workspace member with write access is required.");
    this.name = "ProjectArtifactForbiddenError";
  }
}

export class ProjectArtifactNotFoundError extends Error {
  constructor() {
    super("The requested artifact was not found.");
    this.name = "ProjectArtifactNotFoundError";
  }
}

export class ProjectArtifactStorageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ProjectArtifactStorageError";
  }
}

function sha256(body: Buffer): string {
  return createHash("sha256").update(body).digest("hex");
}

function validateArtifactBytes(mediaType: string, body: Buffer): void {
  const starts = (...bytes: number[]) => bytes.every((value, index) => body[index] === value);
  const hasAscii = (offset: number, value: string) =>
    body.subarray(offset, offset + value.length).toString("ascii") === value;
  const checks: Record<string, boolean> = {
    "application/zip": starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06) || starts(0x50, 0x4b, 0x07, 0x08),
    "application/vnd.android.package-archive": starts(0x50, 0x4b, 0x03, 0x04),
    "image/png": starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    "image/jpeg": starts(0xff, 0xd8, 0xff),
    "image/gif": hasAscii(0, "GIF87a") || hasAscii(0, "GIF89a"),
    "application/pdf": hasAscii(0, "%PDF-"),
    "model/gltf-binary": hasAscii(0, "glTF"),
    "video/mp4": hasAscii(4, "ftyp"),
  };
  if (mediaType in checks && !checks[mediaType]) {
    throw new ProjectArtifactStorageError("The artifact bytes do not match the declared media type.");
  }
}

function createDefaultDependencies(): ProjectArtifactServiceDependencies {
  return {
    withTransaction: (scope, work) =>
      withAuthenticatedWorkspaceTransaction(scope, (client, access) => {
        if (access.role === "viewer") {
          throw new ProjectArtifactForbiddenError();
        }
        return work(client);
      }),
    repository: {
      reserve: createProjectArtifactUploadIntent,
      finalize: finalizeProjectArtifactUpload,
      list: listProjectArtifacts,
      get: getProjectArtifact,
    },
    storage: createNeonObjectStorage(getNeonObjectStorageConfig()),
  };
}

/**
 * Upload saga: reserve a private, versioned registry row; upload bytes to the
 * separately validated artifact namespace; read them back and verify size,
 * media type, and SHA-256; then expose the row through its one-way finalization
 * transition. A failed external operation leaves an invisible uploading row
 * for a future reconciliation worker.
 */
export async function uploadProjectArtifact(
  input: UploadProjectArtifactInput,
  dependencies?: ProjectArtifactServiceDependencies,
): Promise<ProjectArtifactManifest> {
  if (
    !Buffer.isBuffer(input.body) || input.body.byteLength < 1 ||
    input.body.byteLength > MAX_PROJECT_ARTIFACT_BYTES ||
    input.signal?.aborted
  ) {
    throw new ProjectArtifactStorageError("The artifact upload is empty, oversized, or cancelled.");
  }
  validateArtifactBytes(input.mediaType, input.body);
  const digest = sha256(input.body);
  const active = dependencies ?? createDefaultDependencies();
  const reserveInput: CreateProjectArtifactUploadInput = {
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    orchestrationId: input.orchestrationId,
    taskId: input.taskId ?? null,
    artifactName: input.artifactName,
    filename: input.filename,
    mediaType: input.mediaType,
    byteSize: input.body.byteLength,
    sha256: digest,
    sourceCommit: input.sourceCommit ?? null,
    sourceSnapshotSha256: input.sourceSnapshotSha256 ?? null,
    producingLane: input.producingLane,
    validation: input.validation,
    createdBySubject: input.userSubject,
  };

  const reservation = await active.withTransaction(
    { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
    (client) => active.repository.reserve(client, reserveInput),
  );
  if (input.signal?.aborted) {
    throw new ProjectArtifactStorageError("The artifact upload was cancelled after reservation.");
  }

  try {
    await active.storage.putArtifact({
      objectKey: reservation.storage.objectKey,
      body: input.body,
      sha256: digest,
      contentType: input.mediaType,
      signal: input.signal,
    });
    const stored = await active.storage.getArtifact(reservation.storage.objectKey, input.signal);
    if (
      !stored || stored.contentLength !== input.body.byteLength ||
      stored.body.byteLength !== input.body.byteLength ||
      stored.contentType.toLowerCase() !== input.mediaType.toLowerCase() ||
      sha256(stored.body) !== digest
    ) {
      throw new Error("Artifact object read-back verification failed.");
    }
    if (input.signal?.aborted) throw new Error("Artifact upload was cancelled before finalization.");
    await active.withTransaction(
      { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
      (client) => active.repository.finalize(client, {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        artifactId: reservation.artifactId,
        userSubject: input.userSubject,
      }),
    );
  } catch (error) {
    throw new ProjectArtifactStorageError(
      "The artifact upload did not reach verified registry finalization; it remains unavailable pending reconciliation.",
      { cause: error },
    );
  }

  const finalized = await active.withTransaction(
    { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
    (client) => active.repository.get(client, {
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      orchestrationId: input.orchestrationId,
      artifactId: reservation.artifactId,
    }),
  );
  if (!finalized) throw new ProjectArtifactStorageError("The finalized artifact could not be retrieved.");
  return validateProjectArtifactManifest(finalized);
}

export async function listProjectRunArtifacts(
  input: { tenantId: string; workspaceId: string; orchestrationId: string; userSubject: string },
  dependencies?: ProjectArtifactServiceDependencies,
  authorizeRead?: (client: DatabaseTransactionClient) => Promise<void>,
): Promise<ProjectArtifactManifest[]> {
  const active = dependencies ?? createDefaultDependencies();
  return active.withTransaction(
    { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
    async (client) => {
      // External-agent authorization executes in the same signed transaction as the registry read.
      await authorizeRead?.(client);
      return active.repository.list(client, input);
    },
  );
}

export async function loadProjectArtifact(
  input: { tenantId: string; workspaceId: string; orchestrationId: string; artifactId: string; userSubject: string },
  dependencies?: ProjectArtifactServiceDependencies,
  authorizeRead?: (client: DatabaseTransactionClient) => Promise<void>,
): Promise<{ manifest: ProjectArtifactManifest; body: Buffer }> {
  const active = dependencies ?? createDefaultDependencies();
  const manifest = await active.withTransaction(
    { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
    async (client) => {
      // A grant cannot be revoked between this check and the metadata lookup.
      await authorizeRead?.(client);
      return active.repository.get(client, input);
    },
  );
  if (!manifest) throw new ProjectArtifactNotFoundError();
  const stored = await active.storage.getArtifact(manifest.storage.objectKey);
  if (
    !stored || stored.contentLength !== manifest.byteSize ||
    stored.body.byteLength !== manifest.byteSize ||
    stored.contentType.toLowerCase() !== manifest.mediaType.toLowerCase() ||
    sha256(stored.body) !== manifest.sha256
  ) {
    throw new ProjectArtifactStorageError("The stored artifact failed delivery integrity verification.");
  }
  return { manifest, body: stored.body };
}
