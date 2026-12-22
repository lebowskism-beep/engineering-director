import { createHash, randomUUID } from "node:crypto";
import {
  createNeonObjectStorage,
  getNeonObjectStorageConfig,
} from "../../../../src/storage/neon-object-storage.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const PREVIEW_STORAGE_BRANCH_ID = "br-morning-bar-bm4iwmge";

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

export async function GET(): Promise<Response> {
  if (process.env.VERCEL_ENV !== "preview") {
    return new Response(null, { status: 404 });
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
    return new Response(null, { status: 404 });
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
    console.error(`[storage-smoke] ${stage} failed`, safeFailureDetails(error));
  } finally {
    if (uploadAttempted) {
      try {
        await storage.deleteArchive(objectKey);
      } catch (error) {
        cleanupSucceeded = false;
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
    },
    {
      status: ok ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
