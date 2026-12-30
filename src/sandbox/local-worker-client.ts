import { createHash, randomBytes, randomUUID, type KeyLike } from "node:crypto";
import {
  LocalWorkerJobSchema,
  LocalWorkerResultSchema,
  LOCAL_WORKER_MAX_SNAPSHOT_BYTES,
  type LocalWorkerJob,
  type LocalWorkerResult,
} from "./local-worker-protocol.js";
import { signWorkerRequest } from "./local-worker-auth.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface LocalWorkerClientIdentity {
  workerId: string;
  keyId: string;
  privateKey: KeyLike;
}

export interface LocalWorkerClientOptions {
  baseUrl: string;
  identity: LocalWorkerClientIdentity;
  fetchImplementation?: typeof fetch;
  now?: () => number;
}

export class LocalWorkerHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "LocalWorkerHttpError";
  }
}

function validateBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Apprentice worker API URL is invalid.");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error("Apprentice worker API must be an HTTPS origin without credentials or a path.");
  }
  return url;
}

async function readBoundedBytes(response: Response, limit: number): Promise<Buffer> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    if (!/^\d+$/.test(declaredLength) || Number(declaredLength) > limit) {
      throw new Error("Apprentice worker response exceeds its transfer limit.");
    }
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = Buffer.from(next.value);
      total += chunk.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error("Apprentice worker response exceeds its transfer limit.");
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export class LocalWorkerHttpClient {
  private readonly origin: URL;
  private readonly fetchImplementation: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly options: LocalWorkerClientOptions) {
    if (!UUID_PATTERN.test(options.identity.workerId) || !/^[A-Za-z0-9_-]{1,128}$/.test(options.identity.keyId)) {
      throw new Error("Paired worker identity is invalid.");
    }
    this.origin = validateBaseUrl(options.baseUrl);
    this.fetchImplementation = options.fetchImplementation ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async heartbeat(signal?: AbortSignal): Promise<{
    serverTime: number;
    recovery: { recovered: number; requeued: number; exhausted: number };
  }> {
    const payload = await this.postJson("/api/worker/v1/heartbeat", {}, 16_384, signal);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new Error("Apprentice returned an invalid worker heartbeat response.");
    }
    const value = payload as Record<string, unknown>;
    const recovery = value.recovery;
    if (
      value.accepted !== true ||
      value.workerId !== this.options.identity.workerId ||
      !Number.isSafeInteger(value.serverTime) ||
      typeof recovery !== "object" || recovery === null || Array.isArray(recovery)
    ) {
      throw new Error("Apprentice returned an invalid worker heartbeat response.");
    }
    const counts = recovery as Record<string, unknown>;
    if (
      !Number.isSafeInteger(counts.recovered) || Number(counts.recovered) < 0 ||
      !Number.isSafeInteger(counts.requeued) || Number(counts.requeued) < 0 ||
      !Number.isSafeInteger(counts.exhausted) || Number(counts.exhausted) < 0 ||
      Number(counts.recovered) !== Number(counts.requeued) + Number(counts.exhausted)
    ) {
      throw new Error("Apprentice returned invalid worker recovery counts.");
    }
    return {
      serverTime: value.serverTime as number,
      recovery: {
        recovered: counts.recovered as number,
        requeued: counts.requeued as number,
        exhausted: counts.exhausted as number,
      },
    };
  }

  async claim(signal?: AbortSignal): Promise<LocalWorkerJob | null> {
    const payload = await this.postJson("/api/worker/v1/jobs/claim", {}, 16_384, signal);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new Error("Apprentice returned an invalid worker claim response.");
    }
    const job = (payload as Record<string, unknown>).job;
    if (job === null) return null;
    const parsed = LocalWorkerJobSchema.parse(job);
    if (parsed.workerId !== this.options.identity.workerId) {
      throw new Error("Apprentice assigned a job to a different paired worker identity.");
    }
    return parsed;
  }

  async renewLease(
    job: Pick<LocalWorkerJob, "jobId" | "attemptId" | "fencingToken">,
    signal?: AbortSignal,
  ): Promise<{ renewed: boolean; runtimeLimitReached: boolean; leaseExpiresAt: number | null }> {
    if (!UUID_PATTERN.test(job.jobId) || !UUID_PATTERN.test(job.attemptId) || !/^[1-9][0-9]{0,18}$/.test(job.fencingToken)) {
      throw new Error("Worker lease identity is invalid.");
    }
    const payload = await this.postJson(
      `/api/worker/v1/jobs/${job.jobId}/lease`,
      { attemptId: job.attemptId, fencingToken: job.fencingToken },
      16_384,
      signal,
    );
    if (
      typeof payload !== "object" || payload === null || Array.isArray(payload) ||
      typeof (payload as Record<string, unknown>).renewed !== "boolean" ||
      typeof (payload as Record<string, unknown>).runtimeLimitReached !== "boolean"
    ) {
      throw new Error("Apprentice returned an invalid lease renewal response.");
    }
    const expiry = (payload as Record<string, unknown>).leaseExpiresAt;
    if (expiry !== null && (!Number.isSafeInteger(expiry) || Number(expiry) < 1)) {
      throw new Error("Apprentice returned an invalid lease expiry.");
    }
    return {
      renewed: (payload as Record<string, unknown>).renewed as boolean,
      runtimeLimitReached: (payload as Record<string, unknown>).runtimeLimitReached as boolean,
      leaseExpiresAt: typeof expiry === "number" ? expiry : null,
    };
  }

  async downloadSnapshot(
    job: Pick<LocalWorkerJob, "jobId" | "attemptId" | "fencingToken" | "snapshotSha256" | "snapshotBytes" | "snapshotId" | "workspaceRevision">,
    signal?: AbortSignal,
  ): Promise<{ archive: Buffer; manifestSha256: string; repository: string }> {
    if (!UUID_PATTERN.test(job.jobId) || !UUID_PATTERN.test(job.attemptId) || !/^[1-9][0-9]{0,18}$/.test(job.fencingToken) || !/^[0-9a-f]{64}$/.test(job.snapshotSha256) || !Number.isSafeInteger(job.snapshotBytes) || job.snapshotBytes < 1 || job.snapshotBytes > LOCAL_WORKER_MAX_SNAPSHOT_BYTES) {
      throw new Error("Worker snapshot identity is invalid.");
    }
    const path = `/api/worker/v1/jobs/${job.jobId}/snapshot`;
    const body = Buffer.from(JSON.stringify({
      attemptId: job.attemptId,
      fencingToken: job.fencingToken,
    }), "utf8");
    const response = await this.signedPost(path, body, signal);
    if (!response.ok) throw new LocalWorkerHttpError(response.status, "Apprentice rejected the worker snapshot request.");
    if (response.headers.get("content-type") !== "application/gzip") {
      throw new Error("Apprentice returned an unsupported worker snapshot format.");
    }
    const archive = await readBoundedBytes(response, LOCAL_WORKER_MAX_SNAPSHOT_BYTES);
    const manifestSha256 = response.headers.get("x-apprentice-snapshot-manifest-sha256");
    const repository = response.headers.get("x-apprentice-snapshot-repository");
    if (
      !manifestSha256 || !/^[0-9a-f]{64}$/.test(manifestSha256) ||
      !repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
      archive.byteLength !== job.snapshotBytes ||
      createHash("sha256").update(archive).digest("hex") !== job.snapshotSha256 ||
      response.headers.get("x-apprentice-snapshot-sha256") !== job.snapshotSha256 ||
      response.headers.get("x-apprentice-snapshot-id") !== job.snapshotId ||
      response.headers.get("x-apprentice-snapshot-revision") !== String(job.workspaceRevision)
    ) {
      throw new Error("The downloaded worker snapshot failed its size or SHA-256 integrity check.");
    }
    return { archive, manifestSha256, repository };
  }

  async submitResult(result: LocalWorkerResult, signal?: AbortSignal): Promise<string> {
    const parsed = LocalWorkerResultSchema.parse(result);
    if (parsed.workerId !== this.options.identity.workerId) {
      throw new Error("Worker result identity does not match this paired client.");
    }
    const payload = await this.postJson(
      `/api/worker/v1/jobs/${parsed.jobId}/result`,
      parsed,
      16_384,
      signal,
    );
    if (
      typeof payload !== "object" || payload === null || Array.isArray(payload) ||
      (payload as Record<string, unknown>).accepted !== true ||
      typeof (payload as Record<string, unknown>).resultId !== "string" ||
      !UUID_PATTERN.test((payload as Record<string, unknown>).resultId as string)
    ) {
      throw new Error("Apprentice returned an invalid worker result acknowledgement.");
    }
    return (payload as { resultId: string }).resultId;
  }

  private async postJson(path: string, value: unknown, maxResponseBytes: number, signal?: AbortSignal): Promise<unknown> {
    const body = Buffer.from(JSON.stringify(value), "utf8");
    const response = await this.signedPost(path, body, signal);
    const responseBody = await readBoundedBytes(response, maxResponseBytes);
    if (!response.ok) {
      throw new LocalWorkerHttpError(response.status, "Apprentice rejected the signed worker request.");
    }
    if (!response.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
      throw new Error("Apprentice returned an unsupported worker response format.");
    }
    try {
      return JSON.parse(responseBody.toString("utf8")) as unknown;
    } catch {
      throw new Error("Apprentice returned malformed worker response JSON.");
    }
  }

  private async signedPost(path: string, body: Uint8Array, signal?: AbortSignal): Promise<Response> {
    if (!/^\/api\/worker\/v1\/[a-z0-9/_-]+$/.test(path) || path.includes("//") || path.includes("..")) {
      throw new Error("Worker API route is invalid.");
    }
    const timestamp = this.now();
    const signed = signWorkerRequest({
      workerId: this.options.identity.workerId,
      keyId: this.options.identity.keyId,
      requestId: randomUUID(),
      timestamp,
      nonce: randomBytes(32).toString("base64url"),
      method: "POST",
      path,
      body,
    }, this.options.identity.privateKey);

    return this.fetchImplementation(new URL(path, this.origin), {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json, application/gzip",
        "X-Apprentice-Worker-Id": signed.workerId,
        "X-Apprentice-Worker-Key-Id": signed.keyId,
        "X-Apprentice-Worker-Request-Id": signed.requestId,
        "X-Apprentice-Worker-Timestamp": String(signed.timestamp),
        "X-Apprentice-Worker-Nonce": signed.nonce,
        "X-Apprentice-Worker-Body-SHA256": signed.bodySha256,
        "X-Apprentice-Worker-Signature": signed.signature,
      },
      body: Buffer.from(body),
    });
  }
}
