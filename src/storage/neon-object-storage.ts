import { createHash, createHmac } from "node:crypto";
import type { WorkspaceObjectStorage, StoredWorkspaceArchive } from "./workspace-object-storage.js";
export type { StoredWorkspaceArchive } from "./workspace-object-storage.js";
export type NeonObjectStorage = WorkspaceObjectStorage;
export type NeonArtifactObjectStorage = WorkspaceObjectStorage & import("./workspace-object-storage.js").WorkspaceArtifactObjectStorage;

const BUCKET = "engineering-workspaces";
const MAX_ARCHIVE_BYTES = 25_000_000;
const OBJECT_KEY_PATTERN =
  /^tenants\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/workspaces\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/snapshots\/[0-9a-f]{64}\.snapshot\.gz$/;
const STORAGE_HOST_PATTERN =
  /^(br-[a-z0-9-]+)\.storage\.c-\d+\.(us-east-1|us-east-2|eu-central-1|ap-southeast-1)\.aws\.neon\.tech$/;

const ARTIFACT_OBJECT_KEY_PATTERN =
  /^tenants\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/workspaces\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/artifacts\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/v[1-9][0-9]*\/[0-9a-f]{64}\.artifact$/;
function validateArtifactObjectKey(objectKey: string): void {
  if (objectKey.length > 1024 || !ARTIFACT_OBJECT_KEY_PATTERN.test(objectKey) ||
      objectKey.includes("..") || objectKey.includes("//")) {
    throw new Error("The workspace artifact object key is invalid.");
  }
}
function validateArtifactContentType(contentType: string): void {
  if (contentType.length > 127 ||
      !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(contentType)) {
    throw new Error("The workspace artifact media type is invalid.");
  }
}
export interface NeonObjectStorageConfig {
  endpoint: string;
  region: string;
  branchId: string;
  accessKeyId: string;
  secretAccessKey: string;
}

type FetchLike = typeof fetch;

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function validateObjectKey(objectKey: string): void {
  if (
    objectKey.length > 1024 ||
    !OBJECT_KEY_PATTERN.test(objectKey) ||
    objectKey.includes("..") ||
    objectKey.includes("//")
  ) {
    throw new Error("The workspace archive object key is invalid.");
  }
}

function validateConfig(config: NeonObjectStorageConfig, allowLoopbackHttpForTests = false): URL {
  let endpoint: URL;
  try {
    endpoint = new URL(config.endpoint);
  } catch {
    throw new Error("Workspace object storage is not configured correctly.");
  }

  // The explicit test-only switch permits a single loopback HTTP endpoint.
  // It cannot be enabled through environment configuration or normal callers.
  const isLoopbackTestEndpoint =
    allowLoopbackHttpForTests &&
    endpoint.protocol === "http:" &&
    endpoint.hostname === "127.0.0.1" &&
    endpoint.port === "9090";
  const regionMatch = STORAGE_HOST_PATTERN.exec(endpoint.hostname);
  if (
    (!isLoopbackTestEndpoint && endpoint.protocol !== "https:") ||
    endpoint.username ||
    endpoint.password ||
    (!isLoopbackTestEndpoint && endpoint.port) ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.pathname !== "/" ||
    (!isLoopbackTestEndpoint && (!regionMatch ||
      regionMatch[1] !== config.branchId ||
      regionMatch[2] !== config.region)) ||
    !config.branchId ||
    !config.region ||
    !config.accessKeyId ||
    config.accessKeyId.length > 256 ||
    !config.secretAccessKey ||
    config.secretAccessKey.length > 512
  ) {
    throw new Error("Workspace object storage is not configured correctly.");
  }

  return endpoint;
}

function signRequest(input: {
  method: string;
  url: URL;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadHash: string;
  contentType?: string;
  now: Date;
}): Record<string, string> {
  const amzDate = input.now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const canonicalHeaderEntries = [
    ...(input.contentType ? [["content-type", input.contentType] as const] : []),
    ["host", input.url.host.toLowerCase()] as const,
    ["x-amz-content-sha256", input.payloadHash] as const,
    ["x-amz-date", amzDate] as const,
  ];
  const canonicalHeaders = canonicalHeaderEntries
    .map(([name, value]) => `${name}:${value}\n`)
    .join("");
  const signedHeaders = canonicalHeaderEntries.map(([name]) => name).join(";");
  const canonicalRequest = [
    input.method,
    input.url.pathname,
    "",
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/${input.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256(Buffer.from(canonicalRequest, "utf8")),
  ].join("\n");
  const dateKey = hmac(`AWS4${input.secretAccessKey}`, dateStamp);
  const regionKey = hmac(dateKey, input.region);
  const serviceKey = hmac(regionKey, "s3");
  const signingKey = hmac(serviceKey, "aws4_request");
  const signature = createHmac("sha256", signingKey)
    .update(stringToSign, "utf8")
    .digest("hex");

  return {
    ...(input.contentType ? { "content-type": input.contentType } : {}),
    "x-amz-content-sha256": input.payloadHash,
    "x-amz-date": amzDate,
    authorization:
      `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function readContentLength(response: Response): number {
  const raw = response.headers.get("content-length");
  if (!raw || !/^\d+$/.test(raw)) {
    throw new Error("The workspace archive response has no valid content length.");
  }
  const length = Number(raw);
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_ARCHIVE_BYTES) {
    throw new Error("The workspace archive exceeds the permitted size.");
  }
  return length;
}

async function readBoundedBody(response: Response, expectedLength: number): Promise<Buffer> {
  if (!response.body) {
    throw new Error("The workspace archive response body is missing.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ARCHIVE_BYTES || total > expectedLength) {
        await reader.cancel();
        throw new Error("The workspace archive response exceeds its declared size.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total !== expectedLength) {
    throw new Error("The workspace archive response length does not match its metadata.");
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total);
}

class NeonObjectStorageHttpError extends Error {
  readonly status: number;
  readonly s3Code: string | null;

  constructor(action: string, status: number, s3Code: string | null) {
    super(`Workspace archive ${action} failed (HTTP ${status}).`);
    this.name = "NeonObjectStorageHttpError";
    this.status = status;
    this.s3Code = s3Code;
  }
}

const MAX_ERROR_BODY_BYTES = 4_096;

async function readBoundedErrorBody(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAX_ERROR_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = MAX_ERROR_BODY_BYTES - total;
      const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(chunk);
      total += chunk.byteLength;
      if (chunk.byteLength !== value.byteLength || total === MAX_ERROR_BODY_BYTES) {
        await reader.cancel();
        break;
      }
    }
  } catch {
    // Provider error details are diagnostic only; preserve the HTTP status.
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total));
}

async function createStorageHttpError(
  action: string,
  response: Response,
): Promise<NeonObjectStorageHttpError> {
  const body = await readBoundedErrorBody(response);
  const code = /<Code>\s*([A-Za-z0-9_]+)\s*<\/Code>/i.exec(body)?.[1] ?? null;
  return new NeonObjectStorageHttpError(action, response.status, code);
}

export function createNeonObjectStorage(
  config: NeonObjectStorageConfig,
  options: {
    fetch?: FetchLike;
    now?: () => Date;
    /** Allows only http://127.0.0.1:9090 for isolated S3Mock integration tests. */
    allowLoopbackHttpForTests?: boolean;
  } = {},
): NeonArtifactObjectStorage {
  const endpoint = validateConfig(config, options.allowLoopbackHttpForTests === true);
  const requestFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());

  function objectUrl(objectKey: string, artifact = false): URL {
    if (artifact) validateArtifactObjectKey(objectKey);
    else validateObjectKey(objectKey);
    const url = new URL(endpoint);
    url.pathname =
      `/${BUCKET}/` + objectKey.split("/").map(encodePathSegment).join("/");
    return url;
  }

  async function request(
    method: "PUT" | "GET" | "HEAD" | "DELETE",
    objectKey: string,
    body?: Buffer,
    signal?: AbortSignal,
    contentType?: string,
    artifact = false,
  ): Promise<Response> {
    const url = objectUrl(objectKey, artifact);
    const payloadHash = sha256(body ?? Buffer.alloc(0));
    const headers = signRequest({
      method,
      url,
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      payloadHash,
      ...(body ? { contentType: contentType ?? "application/gzip" } : {}),
      now: now(),
    });
    if (body) headers["content-type"] = contentType ?? "application/gzip";
    if (body) headers["content-length"] = String(body.byteLength);

    return requestFetch(url, {
      method,
      headers,
      ...(body ? { body: Uint8Array.from(body) } : {}),
      cache: "no-store",
      redirect: "error",
      signal,
    });
  }

  return {
    async putArtifact({ objectKey, body, sha256: expectedSha256, contentType, signal }) {
      validateArtifactObjectKey(objectKey);
      validateArtifactContentType(contentType);
      const keyDigest = objectKey.split("/").at(-1)?.slice(0, 64);
      if (!Buffer.isBuffer(body) || body.byteLength < 1 || body.byteLength > MAX_ARCHIVE_BYTES ||
          !/^[0-9a-f]{64}$/.test(expectedSha256) || keyDigest !== expectedSha256 ||
          sha256(body) !== expectedSha256) {
        throw new Error("The workspace artifact failed its size or integrity checks.");
      }
      const response = await request("PUT", objectKey, body, signal, contentType, true);
      if (!response.ok) throw await createStorageHttpError("artifact upload", response);
    },

    async getArtifact(objectKey, signal) {
      validateArtifactObjectKey(objectKey);
      const keyDigest = objectKey.split("/").at(-1)?.slice(0, 64);
      const response = await request("GET", objectKey, undefined, signal, undefined, true);
      if (response.status === 404) return null;
      if (!response.ok) throw await createStorageHttpError("artifact download", response);
      const contentLength = readContentLength(response);
      const body = await readBoundedBody(response, contentLength);
      if (!keyDigest || sha256(body) !== keyDigest) {
        throw new Error("The workspace artifact content does not match its immutable object key.");
      }
      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
      validateArtifactContentType(contentType);
      return { body, contentLength, contentType, etag: response.headers.get("etag") };
    },

    async putArchive({ objectKey, body, sha256: expectedSha256, signal }) {
      validateObjectKey(objectKey);
      const keyDigest = objectKey.split("/").at(-1)?.slice(0, 64);
      if (keyDigest !== expectedSha256 || 
        !Buffer.isBuffer(body) ||
        body.byteLength < 1 ||
        body.byteLength > MAX_ARCHIVE_BYTES ||
        !/^[0-9a-f]{64}$/.test(expectedSha256) ||
        sha256(body) !== expectedSha256
      ) {
        throw new Error("The workspace archive failed its size or integrity checks.");
      }
      const response = await request("PUT", objectKey, body, signal);
      if (!response.ok) {
        throw await createStorageHttpError("upload", response);
      }
    },

    async getArchive(objectKey, signal) {
      const keyDigest = objectKey.split("/").at(-1)?.slice(0, 64);
      const response = await request("GET", objectKey, undefined, signal);
      if (response.status === 404) return null;
      if (!response.ok) {
        throw await createStorageHttpError("download", response);
      }
      const contentLength = readContentLength(response);
      const body = await readBoundedBody(response, contentLength);
      if (!keyDigest || sha256(body) !== keyDigest) {
        throw new Error("The workspace archive content does not match its immutable object key.");
      }
      return {
        body,
        contentLength,
        etag: response.headers.get("etag"),
      };
    },

    async headArchive(objectKey, signal) {
      const response = await request("HEAD", objectKey, undefined, signal);
      if (response.status === 404) return null;
      if (!response.ok) {
        throw await createStorageHttpError("metadata lookup", response);
      }
      return {
        contentLength: readContentLength(response),
        etag: response.headers.get("etag"),
      };
    },

    async deleteArchive(objectKey, signal) {
      const response = await request("DELETE", objectKey, undefined, signal);
      if (response.status === 404 || response.ok) return;
      throw await createStorageHttpError("deletion", response);
    },
  };
}

export function getNeonObjectStorageConfig(
  env: Record<string, string | undefined> = process.env,
): NeonObjectStorageConfig {
  const endpoint = env.ED_WORKSPACE_STORAGE_ENDPOINT;
  const region = env.ED_WORKSPACE_STORAGE_REGION;
  const branchId = env.ED_WORKSPACE_STORAGE_BRANCH_ID;
  const accessKeyId = env.ED_WORKSPACE_STORAGE_ACCESS_KEY_ID;
  const secretAccessKey = env.ED_WORKSPACE_STORAGE_SECRET_ACCESS_KEY;
  if (!endpoint || !region || !branchId || !accessKeyId || !secretAccessKey) {
    throw new Error("Workspace object storage is not configured.");
  }
  return { endpoint, region, branchId, accessKeyId, secretAccessKey };
}
