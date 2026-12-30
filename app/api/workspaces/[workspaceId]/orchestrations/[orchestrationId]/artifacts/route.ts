import { authenticateNeonUser } from "../../../../../../../src/auth/neon-managed-auth.js";
import { ExternalAgentGrantRequiredError } from "../../../../../../../src/auth/external-agent-grants.js";
import { hasActiveExternalAgentGrant } from "../../../../../../../src/db/external-agent-grants.js";
import { withAuthenticatedWorkspaceTransaction } from "../../../../../../../src/db/workspace-transaction.js";
import { WorkspaceAccessError } from "../../../../../../../src/db/workspace-transaction.js";
import { ProjectArtifactRepositoryError } from "../../../../../../../src/db/project-artifacts.js";
import { TenantSelectionError } from "../../../../../../../src/web/tenant-context.js";
import { MAX_PROJECT_ARTIFACT_BYTES } from "../../../../../../../src/artifacts/project-artifact-contract.js";
import {
  listProjectRunArtifacts,
  loadProjectArtifact,
  ProjectArtifactForbiddenError,
  ProjectArtifactNotFoundError,
  ProjectArtifactStorageError,
  uploadProjectArtifact,
} from "../../../../../../../src/artifacts/project-artifact-service.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const TENANT_HEADER = "x-engineering-director-tenant";
const METADATA_HEADER = "x-apprentice-artifact-metadata";
const MAX_METADATA_BYTES = 12_000;

function privateJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function sameOriginOrNativeBearer(request: Request): boolean {
  if (/^Bearer\s+[^\s]+$/i.test(request.headers.get("authorization")?.trim() ?? "")) return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}

async function authenticate(request: Request) {
  if (!sameOriginOrNativeBearer(request)) return { response: privateJson({ error: "This request was not accepted." }, 403) } as const;
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) return { response: privateJson({ error: "Sign in to continue." }, 401) } as const;
    return { identity } as const;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return { response: privateJson({ error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." }, status) } as const;
  }
}

async function readBoundedBytes(request: Request): Promise<Buffer> {
  const rawLength = request.headers.get("content-length");
  if (!rawLength || !/^\d+$/.test(rawLength)) throw new Error("content_length_required");
  const declaredLength = Number(rawLength);
  if (!Number.isSafeInteger(declaredLength) || declaredLength < 1) throw new Error("invalid_content_length");
  if (declaredLength > MAX_PROJECT_ARTIFACT_BYTES) throw new Error("body_too_large");
  if (!request.body) throw new Error("body_missing");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PROJECT_ARTIFACT_BYTES || total > declaredLength) {
        await reader.cancel();
        throw new Error("body_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total !== declaredLength) throw new Error("content_length_mismatch");
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total);
}

interface ArtifactMetadata {
  artifactName: string;
  filename: string;
  mediaType: string;
  taskId?: string | null;
  /** Provenance is assigned by the authenticated server route, never by the caller. */
  producingLane: "user-upload";
  validation: [];
  sourceCommit: null;
  sourceSnapshotSha256: null;
}

function parseMetadata(request: Request): ArtifactMetadata {
  const raw = request.headers.get(METADATA_HEADER);
  if (!raw || Buffer.byteLength(raw, "utf8") > MAX_METADATA_BYTES) throw new Error("metadata_missing_or_large");
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("metadata_invalid");
  const item = value as Record<string, unknown>;
  const allowed = new Set(["artifactName","filename","mediaType","taskId"]);
  if (Object.keys(item).some((key) => !allowed.has(key)) ||
      typeof item.artifactName !== "string" || typeof item.filename !== "string" ||
      typeof item.mediaType !== "string" ||
      (item.taskId !== undefined && item.taskId !== null && typeof item.taskId !== "string")) {
    throw new Error("metadata_invalid");
  }
  return {
    artifactName: item.artifactName,
    filename: item.filename,
    mediaType: item.mediaType,
    producingLane: "user-upload",
    validation: [],
    sourceCommit: null,
    sourceSnapshotSha256: null,
    ...(item.taskId !== undefined ? { taskId: item.taskId as string | null } : {}),
  };
}

function mapFailure(error: unknown): Response {
  if (error instanceof ExternalAgentGrantRequiredError) return privateJson({ error: "The connected application has not been granted artifact-read permission." }, 403);
  if (error instanceof WorkspaceAccessError) return privateJson({ error: "The active workspace or project run was not found." }, 404);
  if (error instanceof TenantSelectionError) {
    const status = error.code === "tenant_selection_required" ? 409 : error.code === "invalid_tenant" ? 400 : 403;
    return privateJson({ error: error.message, code: error.code }, status);
  }
  if (error instanceof ProjectArtifactForbiddenError) return privateJson({ error: error.message }, 403);
  if (error instanceof ProjectArtifactNotFoundError) return privateJson({ error: error.message }, 404);
  if (error instanceof ProjectArtifactRepositoryError) {
    const status = error.code === "project_run_not_found" || error.code === "artifact_not_found" ? 404 : 400;
    return privateJson({ error: error.message }, status);
  }
  if (error instanceof ProjectArtifactStorageError) return privateJson({ error: error.message }, 503);
  return privateJson({ error: "The artifact operation could not be completed." }, 503);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string; orchestrationId: string }> },
): Promise<Response> {
  const auth = await authenticate(request);
  if ("response" in auth) return auth.response ?? privateJson({ error: "Authentication is required." }, 401);
  const { workspaceId, orchestrationId } = await context.params;
  if (!validUuid(workspaceId) || !validUuid(orchestrationId)) return privateJson({ error: "Valid workspace and project-run identifiers are required." }, 400);
  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId) return privateJson({ error: "Select a tenant to continue.", code: "tenant_selection_required" }, 409);
  const artifactId = new URL(request.url).searchParams.get("artifactId");
  try {
    const authorizeRead = auth.identity.oauthClientId === undefined ? undefined : async (client: import("../../../../../../../src/db/transaction.js").DatabaseTransactionClient) => {
      const granted = await hasActiveExternalAgentGrant(client, {
        tenantId, workspaceId, actorSubject: auth.identity.userSubject,
        oauthClientId: auth.identity.oauthClientId!, capability: "artifact.read",
      });
      if (!granted) throw new ExternalAgentGrantRequiredError();
    };
    if (artifactId !== null) {
      if (!validUuid(artifactId)) return privateJson({ error: "A valid artifact identifier is required." }, 400);
      const result = await loadProjectArtifact({
        tenantId, workspaceId, orchestrationId, artifactId, userSubject: auth.identity.userSubject,
      }, undefined, authorizeRead);
      const safeFilename = result.manifest.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
      return new Response(new Uint8Array(result.body), {
        status: 200,
        headers: {
          "Cache-Control": "private, no-store",
          "Content-Type": result.manifest.mediaType,
          "Content-Length": String(result.body.byteLength),
          "Content-Disposition": `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodeURIComponent(result.manifest.filename)}`,
          "X-Content-Type-Options": "nosniff",
          "X-Apprentice-Artifact-SHA256": result.manifest.sha256,
        },
      });
    }
    const artifacts = await listProjectRunArtifacts({
      tenantId, workspaceId, orchestrationId, userSubject: auth.identity.userSubject,
    }, undefined, authorizeRead);
    return privateJson({ artifacts });
  } catch (error) {
    return mapFailure(error);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; orchestrationId: string }> },
): Promise<Response> {
  const auth = await authenticate(request);
  if ("response" in auth) return auth.response ?? privateJson({ error: "Authentication is required." }, 401);
  if (auth.identity.oauthClientId) {
    return privateJson({ error: "External OAuth clients cannot upload artifacts through this user-upload endpoint." }, 403);
  }
  const { workspaceId, orchestrationId } = await context.params;
  if (!validUuid(workspaceId) || !validUuid(orchestrationId)) return privateJson({ error: "Valid workspace and project-run identifiers are required." }, 400);
  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId) return privateJson({ error: "Select a tenant to continue.", code: "tenant_selection_required" }, 409);
  if (request.headers.get("content-type")?.toLowerCase().split(";")[0] !== "application/octet-stream") {
    return privateJson({ error: "Artifact bytes must be sent as application/octet-stream." }, 415);
  }
  let metadata: ArtifactMetadata;
  let body: Buffer;
  try {
    metadata = parseMetadata(request);
    body = await readBoundedBytes(request);
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    const status = code === "body_too_large" ? 413
      : code === "content_length_required" ? 411
      : code.startsWith("metadata_") || code === "metadata_invalid" ? 400
      : 400;
    return privateJson({ error: status === 413 ? "The artifact exceeds the 25 MB upload limit." : "The artifact upload request is invalid." }, status);
  }
  try {
    const manifest = await uploadProjectArtifact({
      tenantId, workspaceId, orchestrationId, userSubject: auth.identity.userSubject,
      ...metadata, body,
    });
    return privateJson({ artifact: manifest }, 201);
  } catch (error) {
    return mapFailure(error);
  }
}
