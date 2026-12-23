import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createNeonObjectStorage,
  getNeonObjectStorageConfig,
} from "../../../../src/storage/neon-object-storage.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const PREVIEW_STORAGE_BRANCH_ID = "br-square-cherry-bnebyc7x";
const STORAGE_SMOKE_TOKEN_ENV = "ED_PREVIEW_STORAGE_SMOKE_TOKEN";

type StorageFailureStage = "upload" | "readback" | "cleanup";
type StorageFailureCategory =
  | "INVALID_CREDENTIAL"
  | "SIGNATURE_REJECTED"
  | "ACCESS_DENIED"
  | "REQUEST_TIME_SKEW"
  | "STORAGE_CONFIGURATION_ERROR"
  | "STORAGE_RESOURCE_NOT_FOUND"
  | "AUTHENTICATION_OR_AUTHORIZATION_FAILED"
  | "STORAGE_SERVICE_ERROR"
  | "NETWORK_ERROR"
  | "READBACK_MISMATCH"
  | "STORAGE_REQUEST_FAILED";

function hasSmokeAuthorization(request: Request): boolean {
  const expected = process.env[STORAGE_SMOKE_TOKEN_ENV];
  const authorization = request.headers.get("authorization");
  if (
    !expected ||
    expected.length < 32 ||
    expected.length > 4096 ||
    /[\r\n]/.test(expected) ||
    !authorization?.startsWith("Bearer ")
  ) {
    return false;
  }
  const suppliedBytes = Buffer.from(authorization.slice("Bearer ".length), "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return suppliedBytes.byteLength === expectedBytes.byteLength &&
    timingSafeEqual(suppliedBytes, expectedBytes);
}

function safeFailureCategory(error: unknown): StorageFailureCategory {
  const details = safeFailureDetails(error);
  if (details.s3Code === "InvalidAccessKeyId") return "INVALID_CREDENTIAL";
  if (details.s3Code === "SignatureDoesNotMatch") return "SIGNATURE_REJECTED";
  if (details.s3Code === "AccessDenied") return "ACCESS_DENIED";
  if (details.s3Code === "RequestTimeTooSkewed") return "REQUEST_TIME_SKEW";
  if (details.s3Code === "InvalidBucketName") return "STORAGE_CONFIGURATION_ERROR";
  if (details.s3Code === "NoSuchBucket" || details.s3Code === "NoSuchKey") {
    return "STORAGE_RESOURCE_NOT_FOUND";
  }
  if (details.httpStatus === 403) return "AUTHENTICATION_OR_AUTHORIZATION_FAILED";
  if (details.httpStatus === 404) return "STORAGE_RESOURCE_NOT_FOUND";
  if (details.httpStatus !== null && details.httpStatus >= 500) return "STORAGE_SERVICE_ERROR";
  if (details.errorName === "TypeError") return "NETWORK_ERROR";
  return "STORAGE_REQUEST_FAILED";
}

function safeFailureDetails(error: unknown): {
  errorName: string;
  httpStatus: number | null;
  s3Code: string | null;
} {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  const message = error instanceof Error ? error.message : "";
  const record = typeof error === "object" && error !== null
    ? error as { status?: unknown; s3Code?: unknown }
    : {};
  const status = typeof record.status === "number" && Number.isInteger(record.status)
    ? record.status
    : null;
  const match = /HTTP (\d{3})/.exec(message);
  const s3Code = typeof record.s3Code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(record.s3Code)
    ? record.s3Code
    : null;
  return {
    errorName,
    httpStatus: status ?? (match ? Number(match[1]) : null),
    s3Code,
  };
}

export async function POST(request: Request): Promise<Response> {
  // This endpoint mutates object storage. Keep it Preview-only and require a
  // dedicated operator token before performing any storage operation.
  if (process.env.VERCEL_ENV !== "preview" || !hasSmokeAuthorization(request)) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  let config: ReturnType<typeof getNeonObjectStorageConfig>;
  try {
    config = getNeonObjectStorageConfig();
  } catch {
    return Response.json(
      { ok: false, error: "Preview workspace storage is not configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (config.branchId !== PREVIEW_STORAGE_BRANCH_ID) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  const endpointHost = /^https:\/\/([^/]+)/.exec(config.endpoint)?.[1] ?? "invalid";
  console.info("[storage-smoke] configured endpoint", {
    endpointHost,
    region: config.region,
    branchId: config.branchId,
  });

  const storage = createNeonObjectStorage(config);
  const tenantId = randomUUID();
  const workspaceId = randomUUID();
  const body = Buffer.from(`engineering-director-preview-storage-smoke:${randomUUID()}`, "utf8");
  const sha256 = createHash("sha256").update(body).digest("hex");
  const objectKey = `tenants/${tenantId}/workspaces/${workspaceId}/snapshots/${sha256}.snapshot.gz`;

  let verified = false;
  let cleanupSucceeded = true;
  let uploadAttempted = false;
  let stage: "upload" | "readback" = "upload";
  const failures: Array<{ stage: StorageFailureStage; category: StorageFailureCategory }> = [];
  try {
    uploadAttempted = true;
    await storage.putArchive({ objectKey, body, sha256 });
    stage = "readback";
    const [head, stored] = await Promise.all([
      storage.headArchive(objectKey),
      storage.getArchive(objectKey),
    ]);
    verified = Boolean(
      head &&
      stored &&
      head.contentLength === body.byteLength &&
      stored.contentLength === body.byteLength &&
      stored.body.equals(body),
    );
    if (!verified) {
      failures.push({ stage: "readback", category: "READBACK_MISMATCH" });
      console.error("[storage-smoke] read-back mismatch", {
        headFound: Boolean(head),
        archiveFound: Boolean(stored),
        headLengthMatches: head?.contentLength === body.byteLength,
        archiveLengthMatches: stored?.contentLength === body.byteLength,
        bodyMatches: stored?.body.equals(body) ?? false,
      });
    }
  } catch (error) {
    verified = false;
    failures.push({ stage, category: safeFailureCategory(error) });
    console.error(`[storage-smoke] ${stage} failed`, safeFailureDetails(error));
  } finally {
    if (uploadAttempted) {
      try {
        await storage.deleteArchive(objectKey);
      } catch (error) {
        cleanupSucceeded = false;
        failures.push({ stage: "cleanup", category: safeFailureCategory(error) });
        console.error("[storage-smoke] cleanup failed", safeFailureDetails(error));
      }
    }
  }

  const ok = verified && cleanupSucceeded;
  return Response.json(
    {
      ok,
      uploadAndReadVerified: verified,
      cleanupSucceeded,
      byteCount: body.byteLength,
      ...(failures.length > 0 ? { failures } : {}),
    },
    {
      status: ok ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
