import { createHash, randomUUID } from "node:crypto";
import {
  createNeonObjectStorage,
  getNeonObjectStorageConfig,
} from "../../../../src/storage/neon-object-storage.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const PREVIEW_STORAGE_BRANCH_ID = "br-morning-bar-bm4iwmge";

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

  const storage = createNeonObjectStorage(config);
  const tenantId = randomUUID();
  const workspaceId = randomUUID();
  const body = Buffer.from(`engineering-director-preview-storage-smoke:${randomUUID()}`, "utf8");
  const sha256 = createHash("sha256").update(body).digest("hex");
  const objectKey = `tenants/${tenantId}/workspaces/${workspaceId}/snapshots/${sha256}.snapshot.gz`;

  let verified = false;
  let cleanupSucceeded = true;
  let uploadAttempted = false;
  try {
    uploadAttempted = true;
    await storage.putArchive({ objectKey, body, sha256 });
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
  } catch {
    verified = false;
  } finally {
    if (uploadAttempted) {
      try {
        await storage.deleteArchive(objectKey);
      } catch {
        cleanupSucceeded = false;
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
