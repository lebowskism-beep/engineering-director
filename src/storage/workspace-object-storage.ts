export interface StoredWorkspaceArchive {
  body: Buffer;
  contentLength: number;
  etag: string | null;
}

/** Metadata and verified bytes returned for an immutable artifact object. */
export interface StoredWorkspaceArtifact {
  body: Buffer;
  contentLength: number;
  contentType: string;
  etag: string | null;
}

/** Provider-neutral contract for immutable workspace checkpoint objects. */
export interface WorkspaceObjectStorage {
  putArchive(input: {
    objectKey: string;
    body: Buffer;
    sha256: string;
    signal?: AbortSignal;
  }): Promise<void>;
  getArchive(objectKey: string, signal?: AbortSignal): Promise<StoredWorkspaceArchive | null>;
  headArchive(
    objectKey: string,
    signal?: AbortSignal,
  ): Promise<{ contentLength: number; etag: string | null } | null>;
  deleteArchive(objectKey: string, signal?: AbortSignal): Promise<void>;
}

/** Separate binary artifact contract. Snapshot-only consumers need not implement it. */
export interface WorkspaceArtifactObjectStorage {
  putArtifact(input: {
    objectKey: string;
    body: Buffer;
    sha256: string;
    contentType: string;
    signal?: AbortSignal;
  }): Promise<void>;
  getArtifact(objectKey: string, signal?: AbortSignal): Promise<StoredWorkspaceArtifact | null>;
}
