import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { parseRepositoryTarget } from "../security/repository-target.js";
import { validateWorkspaceText, workspaceFilePath } from "./workspace-path.js";

export const MAX_SNAPSHOT_FILES = 400;
export const MAX_SNAPSHOT_FILE_BYTES = 100_000;
export const MAX_SNAPSHOT_TOTAL_BYTES = 20_000_000;
export const MAX_SNAPSHOT_ARCHIVE_BYTES = 25_000_000;
const MAX_SNAPSHOT_JSON_BYTES = 125_000_000;
const FORMAT = "engineering-director-workspace-snapshot";
const VERSION = 1;
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/i;

export interface SnapshotBaseline {
  commitSha: string;
  sha256: string;
  sizeBytes: number;
}

export interface SnapshotFileInput {
  path: string;
  content: string;
  baseline?: SnapshotBaseline;
}

export interface SnapshotManifestFile {
  path: string;
  sizeBytes: number;
  sha256: string;
  baseline: SnapshotBaseline | null;
}

export interface WorkspaceSnapshotManifest {
  version: 1;
  repository: string;
  sourceCommit: string | null;
  workspaceRevision: number;
  files: SnapshotManifestFile[];
}

export interface WorkspaceSnapshotArchive {
  body: Buffer;
  archiveSha256: string;
  manifestSha256: string;
  byteCount: number;
  fileCount: number;
  manifest: WorkspaceSnapshotManifest;
}

export interface DecodedWorkspaceSnapshot {
  manifest: WorkspaceSnapshotManifest;
  files: SnapshotFileInput[];
}

export class WorkspaceSnapshotArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceSnapshotArchiveError";
  }
}

function digest(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  const record = value as Record<string, unknown>;
  return "{" + Object.keys(record).sort().map((key) =>
    JSON.stringify(key) + ":" + stableJson(record[key])
  ).join(",") + "}";
}

function validateBaseline(value: unknown, sourceCommit: string | null): SnapshotBaseline {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WorkspaceSnapshotArchiveError("A workspace baseline record is invalid.");
  }
  const baseline = value as Record<string, unknown>;
  if (
    typeof baseline.commitSha !== "string" ||
    !COMMIT_SHA.test(baseline.commitSha) ||
    typeof baseline.sha256 !== "string" ||
    !SHA256.test(baseline.sha256) ||
    !Number.isSafeInteger(baseline.sizeBytes) ||
    Number(baseline.sizeBytes) < 0 ||
    Number(baseline.sizeBytes) > MAX_SNAPSHOT_FILE_BYTES ||
    sourceCommit === null ||
    baseline.commitSha.toLowerCase() !== sourceCommit
  ) {
    throw new WorkspaceSnapshotArchiveError("A workspace baseline does not match the snapshot's immutable source commit.");
  }
  return {
    commitSha: baseline.commitSha.toLowerCase(),
    sha256: baseline.sha256,
    sizeBytes: Number(baseline.sizeBytes),
  };
}

function validateRepository(repository: string): string {
  try {
    return parseRepositoryTarget(repository).canonical;
  } catch {
    throw new WorkspaceSnapshotArchiveError("The snapshot repository target is invalid.");
  }
}

export function createWorkspaceSnapshotArchive(input: {
  repository: string;
  workspaceRevision: number;
  sourceCommit?: string | null;
  files: SnapshotFileInput[];
}): WorkspaceSnapshotArchive {
  const repository = validateRepository(input.repository);
  if (
    !Number.isSafeInteger(input.workspaceRevision) ||
    input.workspaceRevision < 0 ||
    !Array.isArray(input.files) ||
    input.files.length < 1 ||
    input.files.length > MAX_SNAPSHOT_FILES
  ) {
    throw new WorkspaceSnapshotArchiveError("The snapshot revision or file count is outside the permitted limits.");
  }

  const ordered = [...input.files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  );
  const seen = new Set<string>();
  const seenCaseFolded = new Set<string>();
  let totalBytes = 0;
  const sourceCommits = new Set<string>();
  const files: SnapshotFileInput[] = [];
  const manifestFiles: SnapshotManifestFile[] = [];

  for (const file of ordered) {
    if (typeof file !== "object" || file === null || typeof file.path !== "string") {
      throw new WorkspaceSnapshotArchiveError("A snapshot file record is invalid.");
    }
    try {
      workspaceFilePath(repository, file.path);
    } catch {
      throw new WorkspaceSnapshotArchiveError("A snapshot contains an unsafe workspace path.");
    }
    if (seen.has(file.path)) {
      throw new WorkspaceSnapshotArchiveError("A snapshot contains duplicate file paths.");
    }
    seen.add(file.path);
    const foldedPath = file.path.toLocaleLowerCase("en-US");
    if (seenCaseFolded.has(foldedPath)) {
      throw new WorkspaceSnapshotArchiveError("A snapshot contains paths that collide on case-insensitive filesystems.");
    }
    seenCaseFolded.add(foldedPath);
    if (typeof file.content !== "string") {
      throw new WorkspaceSnapshotArchiveError("Workspace snapshots support UTF-8 text files only.");
    }
    let sizeBytes: number;
    try {
      sizeBytes = validateWorkspaceText(file.content);
    } catch {
      throw new WorkspaceSnapshotArchiveError("A workspace file is invalid or exceeds the 100 KB per-file limit.");
    }
    totalBytes += sizeBytes;
    if (totalBytes > MAX_SNAPSHOT_TOTAL_BYTES) {
      throw new WorkspaceSnapshotArchiveError("The workspace exceeds the 20 MB snapshot limit.");
    }

    const baseline = file.baseline
      ? validateBaseline(file.baseline, input.sourceCommit ? input.sourceCommit.toLowerCase() : null)
      : undefined;
    if (baseline) sourceCommits.add(baseline.commitSha);
    const fileDigest = digest(Buffer.from(file.content, "utf8"));
    files.push({
      path: file.path,
      content: file.content,
      ...(baseline ? { baseline } : {}),
    });
    manifestFiles.push({
      path: file.path,
      sizeBytes,
      sha256: fileDigest,
      baseline: baseline ?? null,
    });
  }

  if (sourceCommits.size > 1) {
    throw new WorkspaceSnapshotArchiveError("The workspace mixes baseline files from different source commits.");
  }
  const sourceCommit = input.sourceCommit ? input.sourceCommit.toLowerCase() : null;
  if (
    (sourceCommit !== null && !COMMIT_SHA.test(sourceCommit)) ||
    (sourceCommits.size === 1 && !sourceCommits.has(sourceCommit ?? ""))
  ) {
    throw new WorkspaceSnapshotArchiveError("The snapshot source commit does not match its file baselines.");
  }

  const manifest: WorkspaceSnapshotManifest = {
    version: VERSION,
    repository,
    sourceCommit,
    workspaceRevision: input.workspaceRevision,
    files: manifestFiles,
  };
  const envelope = {
    format: FORMAT,
    manifest,
    files: files.map(({ path, content }) => ({ path, content })),
  };
  const body = gzipSync(Buffer.from(JSON.stringify(envelope), "utf8"), { level: 6 });
  if (body.byteLength < 1 || body.byteLength > MAX_SNAPSHOT_ARCHIVE_BYTES) {
    throw new WorkspaceSnapshotArchiveError("The compressed workspace snapshot exceeds the 25 MB archive limit.");
  }

  return {
    body,
    archiveSha256: digest(body),
    manifestSha256: digest(stableJson(manifest)),
    byteCount: body.byteLength,
    fileCount: files.length,
    manifest,
  };
}

export function decodeWorkspaceSnapshotArchive(input: {
  body: Buffer;
  expectedArchiveSha256: string;
  expectedManifestSha256: string;
  expectedRepository: string;
}): DecodedWorkspaceSnapshot {
  if (
    !Buffer.isBuffer(input.body) ||
    input.body.byteLength < 1 ||
    input.body.byteLength > MAX_SNAPSHOT_ARCHIVE_BYTES ||
    !SHA256.test(input.expectedArchiveSha256) ||
    !SHA256.test(input.expectedManifestSha256) ||
    digest(input.body) !== input.expectedArchiveSha256
  ) {
    throw new WorkspaceSnapshotArchiveError("The stored workspace snapshot failed its archive integrity check.");
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(gunzipSync(input.body, {
      maxOutputLength: MAX_SNAPSHOT_JSON_BYTES,
    }).toString("utf8"));
  } catch {
    throw new WorkspaceSnapshotArchiveError("The stored workspace snapshot is not a valid bounded gzip archive.");
  }
  if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
    throw new WorkspaceSnapshotArchiveError("The stored workspace snapshot envelope is invalid.");
  }
  const envelope = decoded as Record<string, unknown>;
  if (
    envelope.format !== FORMAT ||
    typeof envelope.manifest !== "object" ||
    envelope.manifest === null ||
    Array.isArray(envelope.manifest) ||
    !Array.isArray(envelope.files)
  ) {
    throw new WorkspaceSnapshotArchiveError("The stored workspace snapshot format is unsupported.");
  }

  const manifest = envelope.manifest as Record<string, unknown>;
  const repository = validateRepository(input.expectedRepository);
  if (
    manifest.version !== VERSION ||
    manifest.repository !== repository ||
    !Number.isSafeInteger(manifest.workspaceRevision) ||
    Number(manifest.workspaceRevision) < 0 ||
    !(manifest.sourceCommit === null ||
      (typeof manifest.sourceCommit === "string" && COMMIT_SHA.test(manifest.sourceCommit))) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length < 1 ||
    manifest.files.length > MAX_SNAPSHOT_FILES ||
    envelope.files.length !== manifest.files.length
  ) {
    throw new WorkspaceSnapshotArchiveError("The stored workspace snapshot manifest is invalid.");
  }
  if (digest(stableJson(manifest)) !== input.expectedManifestSha256) {
    throw new WorkspaceSnapshotArchiveError("The stored workspace snapshot manifest failed its integrity check.");
  }

  const sourceCommit = typeof manifest.sourceCommit === "string"
    ? manifest.sourceCommit.toLowerCase()
    : null;
  const files: SnapshotFileInput[] = [];
  const seen = new Set<string>();
  const seenCaseFolded = new Set<string>();
  let totalBytes = 0;

  for (let index = 0; index < envelope.files.length; index += 1) {
    const rawFile = envelope.files[index];
    const rawManifestFile = manifest.files[index];
    if (
      typeof rawFile !== "object" || rawFile === null || Array.isArray(rawFile) ||
      typeof rawManifestFile !== "object" || rawManifestFile === null || Array.isArray(rawManifestFile)
    ) {
      throw new WorkspaceSnapshotArchiveError("A stored snapshot file record is invalid.");
    }
    const file = rawFile as Record<string, unknown>;
    const entry = rawManifestFile as Record<string, unknown>;
    if (
      typeof file.path !== "string" ||
      file.path !== entry.path ||
      typeof file.content !== "string" ||
      typeof entry.sizeBytes !== "number" ||
      !Number.isSafeInteger(entry.sizeBytes) ||
      typeof entry.sha256 !== "string" ||
      !SHA256.test(entry.sha256)
    ) {
      throw new WorkspaceSnapshotArchiveError("A stored snapshot file does not match its manifest entry.");
    }
    try {
      workspaceFilePath(repository, file.path);
    } catch {
      throw new WorkspaceSnapshotArchiveError("A stored snapshot contains an unsafe workspace path.");
    }
    if (seen.has(file.path)) {
      throw new WorkspaceSnapshotArchiveError("A stored snapshot contains duplicate file paths.");
    }
    seen.add(file.path);
    const foldedPath = file.path.toLocaleLowerCase("en-US");
    if (seenCaseFolded.has(foldedPath)) {
      throw new WorkspaceSnapshotArchiveError("A stored snapshot contains paths that collide on case-insensitive filesystems.");
    }
    seenCaseFolded.add(foldedPath);

    let sizeBytes: number;
    try {
      sizeBytes = validateWorkspaceText(file.content);
    } catch {
      throw new WorkspaceSnapshotArchiveError("A stored snapshot file is invalid or oversized.");
    }
    totalBytes += sizeBytes;
    if (
      totalBytes > MAX_SNAPSHOT_TOTAL_BYTES ||
      sizeBytes !== entry.sizeBytes ||
      digest(Buffer.from(file.content, "utf8")) !== entry.sha256
    ) {
      throw new WorkspaceSnapshotArchiveError("A stored snapshot file failed its size or content integrity check.");
    }

    let baseline: SnapshotBaseline | undefined;
    if (entry.baseline !== null) {
      baseline = validateBaseline(entry.baseline, sourceCommit);
    }
    files.push({
      path: file.path,
      content: file.content,
      ...(baseline ? { baseline } : {}),
    });
  }

  if (
    manifest.files.length !== files.length ||
    files.some((file, index) => index > 0 && files[index - 1].path >= file.path)
  ) {
    throw new WorkspaceSnapshotArchiveError("The stored snapshot file manifest is not in canonical order.");
  }

  return {
    manifest: {
      version: VERSION,
      repository,
      sourceCommit,
      workspaceRevision: Number(manifest.workspaceRevision),
      files: manifest.files as SnapshotManifestFile[],
    },
    files,
  };
}
