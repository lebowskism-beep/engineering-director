import { createHash } from "node:crypto";
import { parseRepositoryTarget } from "../security/repository-target.js";

const API_ROOT = "https://api.github.com";
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_FILE_BYTES = 100_000;
const MAX_DIRECTORY_ENTRIES = 100;
const MAX_CACHED_FILE_ENTRIES = 128;
const MAX_CACHED_FILE_BYTES = 2 * 1024 * 1024;
const FILE_CACHE_TTL_MS = 5 * 60_000;

type CachedRepositoryFile = {
  value: { repository: string; path: string; ref: string; sizeBytes: number; content: string };
  expiresAt: number;
};
const immutableFileCache = new Map<string, CachedRepositoryFile>();
let immutableFileCacheBytes = 0;

function immutableFileCacheKey(repository: string, path: string, ref: string, token?: string, cacheScope?: string): string {
  const credentialScope = createHash("sha256").update(token ?? "").update(String.fromCharCode(0)).update(cacheScope ?? "").digest("hex");
  return [credentialScope, repository.toLowerCase(), ref.toLowerCase(), path].join(String.fromCharCode(0));
}

function getCachedImmutableFile(key: string): CachedRepositoryFile["value"] | null {
  const cached = immutableFileCache.get(key);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    immutableFileCache.delete(key);
    immutableFileCacheBytes -= cached.value.sizeBytes;
    return null;
  }
  immutableFileCache.delete(key);
  immutableFileCache.set(key, cached);
  return { ...cached.value };
}

function cacheImmutableFile(key: string, value: CachedRepositoryFile["value"]): void {
  if (value.sizeBytes > MAX_CACHED_FILE_BYTES) return;
  const previous = immutableFileCache.get(key);
  if (previous) {
    immutableFileCache.delete(key);
    immutableFileCacheBytes -= previous.value.sizeBytes;
  }
  while (immutableFileCache.size >= MAX_CACHED_FILE_ENTRIES || immutableFileCacheBytes + value.sizeBytes > MAX_CACHED_FILE_BYTES) {
    const oldestKey = immutableFileCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const oldest = immutableFileCache.get(oldestKey);
    immutableFileCache.delete(oldestKey);
    if (oldest) immutableFileCacheBytes -= oldest.value.sizeBytes;
  }
  immutableFileCache.set(key, { value: { ...value }, expiresAt: Date.now() + FILE_CACHE_TTL_MS });
  immutableFileCacheBytes += value.sizeBytes;
}

export type GitHubReadErrorCode =
  | "permission_denied"
  | "not_found"
  | "rate_limited"
  | "upstream_failure"
  | "network_failure";

export class GitHubReadError extends Error {
  constructor(readonly code: GitHubReadErrorCode, message: string) {
    super(message);
    this.name = "GitHubReadError";
  }
}

export interface GitHubReadOptions {
  token?: string;
  /** Isolates cached private source across authenticated workspaces and sessions. */
  cacheScope?: string;
  fetchImpl?: typeof fetch;
}

export interface RepositorySummary {
  fullName: string;
  url: string;
  description: string | null;
  visibility: string | null;
  isPrivate: boolean;
  isArchived: boolean;
  defaultBranch: string;
  primaryLanguage: string | null;
  updatedAt: string | null;
}

export interface RepositoryEntry {
  name: string;
  path: string;
  type: "file" | "dir" | "symlink" | "submodule" | "unknown";
  size: number | null;
  url: string | null;
}

function optionalToken(token?: string): string | undefined {
  const value = token ?? process.env.GITHUB_READ_TOKEN;
  return value?.trim() || undefined;
}

function safePath(path: string): string {
  const value = path.trim();
  if (!value || value.length > 500 || value.startsWith("/") || value.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("Repository path is invalid.");
  }
  const segments = value.split("/");
  if (segments.some((part) => !part || part === "." || part === ".." || part.includes(":"))) {
    throw new Error("Repository path contains an invalid segment.");
  }
  return segments.map(encodeURIComponent).join("/");
}

function safeRef(ref?: string): string | undefined {
  if (ref === undefined) return undefined;
  const value = ref.trim();
  if (!value || value.length > 255 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("Git reference is invalid.");
  }
  return value;
}

async function readBoundedBody(response: Response): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_RESPONSE_BYTES) {
    throw new Error("GitHub response exceeds the 1 MB inspection limit.");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("GitHub response exceeds the 1 MB inspection limit.");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(body);
}

async function getJson<T>(url: string, options: GitHubReadOptions): Promise<T> {
  const token = optionalToken(options.token);
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = new Headers({
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers,
      redirect: "error",
    });
  } catch {
    throw new GitHubReadError("network_failure", "GitHub read request could not be completed.");
  }

  if (!response.ok) {
    const retryAfter = response.headers.get("retry-after");
    const primaryRateLimitExhausted = response.headers.get("x-ratelimit-remaining") === "0";
    const secondaryRateLimitSignaled = retryAfter !== null;
    if (response.status === 429 ||
        (response.status === 403 && (primaryRateLimitExhausted || secondaryRateLimitSignaled))) {
      throw new GitHubReadError("rate_limited", "GitHub rate limit reached. Retry after the rate limit resets.");
    }
    if (response.status === 401 || response.status === 403) {
      throw new GitHubReadError("permission_denied", "GitHub denied the read request. Check repository visibility and token permissions.");
    }
    if (response.status === 404) {
      throw new GitHubReadError("not_found", "GitHub repository or path was not found, or the token cannot access it.");
    }
    throw new GitHubReadError("upstream_failure", `GitHub read request failed with HTTP ${response.status}.`);
  }

  let body: string;
  try {
    body = await readBoundedBody(response);
  } catch (error) {
    if (error instanceof TypeError) throw new Error("GitHub returned a response that is not valid UTF-8 text.");
    throw error;
  }
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error("GitHub returned an invalid JSON response.");
  }
}

export async function inspectRepository(
  repository: string,
  options: GitHubReadOptions = {},
): Promise<RepositorySummary> {
  const target = parseRepositoryTarget(repository);
  const data = await getJson<Record<string, unknown>>(
    `${API_ROOT}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repository)}`,
    options,
  );
  if (typeof data.full_name !== "string" || typeof data.default_branch !== "string") {
    throw new Error("GitHub repository response is missing required metadata.");
  }
  return {
    fullName: data.full_name,
    url: typeof data.html_url === "string" ? data.html_url : `https://github.com/${target.canonical}`,
    description: typeof data.description === "string" ? data.description : null,
    visibility: typeof data.visibility === "string" ? data.visibility : null,
    isPrivate: data.private === true,
    isArchived: data.archived === true,
    defaultBranch: data.default_branch,
    primaryLanguage: typeof data.language === "string" ? data.language : null,
    updatedAt: typeof data.updated_at === "string" ? data.updated_at : null,
  };
}

export async function listRepositoryFiles(
  repository: string,
  path = "",
  ref?: string,
  options: GitHubReadOptions = {},
): Promise<{ repository: string; path: string; ref: string | null; entries: RepositoryEntry[]; truncated: boolean }> {
  const target = parseRepositoryTarget(repository);
  const normalizedRef = safeRef(ref);
  const encodedPath = path.trim() ? `/${safePath(path)}` : "";
  const query = normalizedRef ? `?ref=${encodeURIComponent(normalizedRef)}` : "";
  const data = await getJson<unknown>(
    `${API_ROOT}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repository)}/contents${encodedPath}${query}`,
    options,
  );
  if (!Array.isArray(data)) {
    throw new Error("The requested repository path is a file, not a directory.");
  }
  const entries = data.slice(0, MAX_DIRECTORY_ENTRIES).map((item): RepositoryEntry => {
    if (!item || typeof item !== "object") throw new Error("GitHub returned an invalid directory entry.");
    const record = item as Record<string, unknown>;
    const type = record.type;
    return {
      name: typeof record.name === "string" ? record.name : "unknown",
      path: typeof record.path === "string" ? record.path : "",
      type: type === "file" || type === "dir" || type === "symlink" || type === "submodule" ? type : "unknown",
      size: typeof record.size === "number" ? record.size : null,
      url: typeof record.html_url === "string" ? record.html_url : null,
    };
  });
  return {
    repository: target.canonical,
    path: path.trim(),
    ref: normalizedRef ?? null,
    entries,
    truncated: data.length > MAX_DIRECTORY_ENTRIES,
  };
}


export interface RepositoryFileBatchEntry {
  path: string;
  sizeBytes: number | null;
  content?: string;
  omittedReason?: "aggregate_budget_exceeded" | "file_over_100_kb";
}

export interface RepositoryFileBatch {
  repository: string;
  ref: string | null;
  files: RepositoryFileBatchEntry[];
  includedBytes: number;
  estimatedTokens: number;
  truncated: boolean;
}

const MAX_BATCH_FILES = 8;
const MAX_BATCH_BYTES = 48 * 1024;

/**
 * Read a small, ordered set of relevant files in one tool call. The byte cap
 * bounds model context, while the per-file reader retains its 100 KB safety
 * limit. Oversized entries are reported rather than silently truncated.
 */
export async function readRepositoryFiles(
  repository: string,
  paths: string[],
  ref?: string,
  options: GitHubReadOptions = {},
): Promise<RepositoryFileBatch> {
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > MAX_BATCH_FILES) {
    throw new RangeError(`Batch reads require between 1 and ${MAX_BATCH_FILES} paths.`);
  }
  if (new Set(paths).size !== paths.length) {
    throw new Error("Batch read paths must be unique.");
  }
  const target = parseRepositoryTarget(repository);
  const normalizedRef = safeRef(ref);
  const files: RepositoryFileBatchEntry[] = [];
  let includedBytes = 0;
  for (const path of paths) {
    try {
      const file = await readRepositoryFile(target.canonical, path, normalizedRef, options);
      if (includedBytes + file.sizeBytes > MAX_BATCH_BYTES) {
        files.push({ path: file.path, sizeBytes: file.sizeBytes, omittedReason: "aggregate_budget_exceeded" });
        continue;
      }
      files.push({ path: file.path, sizeBytes: file.sizeBytes, content: file.content });
      includedBytes += file.sizeBytes;
    } catch (error) {
      if (error instanceof Error && error.message === "File exceeds the 100 KB read limit.") {
        files.push({ path, sizeBytes: null, omittedReason: "file_over_100_kb" });
        continue;
      }
      throw error;
    }
  }
  return {
    repository: target.canonical,
    ref: normalizedRef ?? null,
    files,
    includedBytes,
    estimatedTokens: Math.ceil(includedBytes / 4),
    truncated: files.some((file) => file.omittedReason !== undefined),
  };
}
export async function readRepositoryFile(
  repository: string,
  path: string,
  ref?: string,
  options: GitHubReadOptions = {},
): Promise<{ repository: string; path: string; ref: string | null; sizeBytes: number; content: string }> {
  const target = parseRepositoryTarget(repository);
  const normalizedPath = safePath(path);
  const normalizedRef = safeRef(ref);
  const immutableRef = normalizedRef && /^[a-f0-9]{40}$/i.test(normalizedRef) ? normalizedRef : null;
  const cacheKey = immutableRef
    ? immutableFileCacheKey(target.canonical, normalizedPath, immutableRef, optionalToken(options.token), options.cacheScope)
    : null;
  if (cacheKey) {
    const cached = getCachedImmutableFile(cacheKey);
    if (cached) return cached;
  }
  const query = normalizedRef ? `?ref=${encodeURIComponent(normalizedRef)}` : "";
  const data = await getJson<Record<string, unknown>>(
    `${API_ROOT}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repository)}/contents/${normalizedPath}${query}`,
    options,
  );
  if (data.type !== "file" || data.encoding !== "base64" || typeof data.content !== "string") {
    throw new Error("The requested path is not a readable regular file.");
  }
  const base64 = data.content.replace(/\s/g, "");
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
    throw new Error("GitHub returned invalid base64 file content.");
  }
  const bytes = Buffer.from(base64, "base64");
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new Error("File exceeds the 100 KB read limit.");
  }
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("File is not valid UTF-8 text and cannot be safely displayed.");
  }
  const result = {
    repository: target.canonical,
    path: typeof data.path === "string" ? data.path : path,
    ref: normalizedRef ?? null,
    sizeBytes: bytes.byteLength,
    content,
  };
  if (cacheKey && immutableRef) cacheImmutableFile(cacheKey, { ...result, ref: immutableRef });
  return result;
}
