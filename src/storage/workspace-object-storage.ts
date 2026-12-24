export interface StoredWorkspaceArchive {
  body: Buffer;
  contentLength: number;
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
