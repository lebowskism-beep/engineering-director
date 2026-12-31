import { createHash, randomUUID } from "node:crypto";
import { authenticateNeonUser } from "../../../../../../../src/auth/neon-managed-auth.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../../../../src/db/workspace-transaction.js";
import { TenantSelectionError } from "../../../../../../../src/web/tenant-context.js";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../../../../src/security/read-bounded-request-text.js";
import { parseAxiomMessageBytes } from "../../../../../../../src/axiom/runtime-protocol.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
const MAX_TTL_SECONDS = 24 * 60 * 60;

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  return Response.json(body, { ...init, headers });
}

function sameOriginOrNativeBearer(request: Request): boolean {
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  if (/^Bearer\s+[^\s]+$/i.test(authorization)) return true;
  const origin = request.headers.get("origin");
  if (!origin) return request.method === "GET" || request.method === "HEAD";
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}

function tenantError(error: unknown): Response | null {
  if (error instanceof TenantSelectionError) {
    const status = error.code === "tenant_selection_required" ? 409
      : error.code === "invalid_tenant" ? 400 : 403;
    return privateJson({ error: error.message, code: error.code }, { status });
  }
  if (error instanceof WorkspaceAccessError) {
    return privateJson({ error: "You do not have access to an active workspace in this organization." }, { status: 403 });
  }
  return null;
}

async function authenticate(request: Request) {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) return { response: privateJson({ error: "Sign in to continue." }, { status: 401 }) };
    if (identity.oauthClientId !== undefined) {
      return { response: privateJson({ error: "External OAuth clients cannot manage Axiom tasks." }, { status: 403 }) };
    }
    return { identity };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return { response: privateJson({ error: status === 401 ? "Your sign-in has expired." : "Sign-in verification is temporarily unavailable." }, { status }) };
  }
}

function stableUuid(namespace: string, value: string): string {
  const bytes = createHash("sha256").update(namespace).update(":").update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function parseTaskBody(value: unknown): { grantId: string; prompt: string; idempotencyKey: string; ttlSeconds: number } | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !["grantId", "prompt", "idempotencyKey", "ttlSeconds"].includes(key))) return null;
  const idempotencyKey = record.idempotencyKey === undefined ? randomUUID() : record.idempotencyKey;
  const ttlSeconds = record.ttlSeconds === undefined ? 900 : record.ttlSeconds;
  if (
    typeof record.grantId !== "string" || !UUID.test(record.grantId) ||
    typeof record.prompt !== "string" || record.prompt.length < 1 || record.prompt.length > 6_000 ||
    record.prompt !== record.prompt.trim() ||
    typeof idempotencyKey !== "string" || !UUID.test(idempotencyKey) ||
    typeof ttlSeconds !== "number" || !Number.isInteger(ttlSeconds) || ttlSeconds < 30 || ttlSeconds > MAX_TTL_SECONDS
  ) return null;
  return { grantId: record.grantId, prompt: record.prompt, idempotencyKey, ttlSeconds };
}

/** Nova/operator task submission and authorized task-result retrieval for one paired runtime. */
export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; runtimeId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) return privateJson({ error: "This request was not accepted." }, { status: 403 });
  const { workspaceId, runtimeId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(runtimeId)) return privateJson({ error: "Valid workspace and runtime identifiers are required." }, { status: 400 });
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }

  let bodyText: string;
  try { bodyText = await readBoundedRequestText(request, 8_192); }
  catch (error) {
    return privateJson({ error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." }, { status: error instanceof RequestBodyTooLargeError ? 413 : 400 });
  }
  let parsed: unknown;
  try { parsed = parseAxiomMessageBytes(Buffer.from(bodyText, "utf8")); }
  catch { return privateJson({ error: "The Axiom task request is invalid." }, { status: 400 }); }
  const input = parseTaskBody(parsed);
  if (!input) return privateJson({ error: "The task request does not match the supported schema." }, { status: 400 });

  const auth = await authenticate(request);
  if ("response" in auth && auth.response) return auth.response;

  const issuedAt = Date.now();
  const identitySeed = `${runtimeId}:${input.grantId}:${input.idempotencyKey}`;
  const taskId = stableUuid("axiom-task", identitySeed);
  const correlationId = stableUuid("axiom-correlation", identitySeed);
  const payload = {
    grantId: input.grantId,
    protocolVersion: 1,
    messageType: "task_request",
    taskId,
    correlationId,
    idempotencyKey: input.idempotencyKey,
    prompt: input.prompt,
    issuedAt,
    expiresAt: issuedAt + input.ttlSeconds * 1_000,
  };
  const payloadBytes = Buffer.from(JSON.stringify(payload), "utf8");
  const payloadSha256 = createHash("sha256").update(payloadBytes).digest("hex");

  try {
    const result = await withAuthenticatedWorkspaceTransaction(
      { userSubject: auth.identity.userSubject, tenantId: request.headers.get(TENANT_HEADER), workspaceId },
      async (client, access) => {
        if (access.role !== "owner" && access.role !== "admin") return { kind: "forbidden" as const };
        const created = await client.query(
          `SELECT message_id::text AS "messageId",
                  delivery_id::text AS "deliveryId", task_id::text AS "taskId",\n                  correlation_id::text AS "correlationId", expires_at::text AS "expiresAt", created, replayed
           FROM axiom_private.operator_enqueue_task(
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
             $6::uuid, $7::uuid, $8::bytea, $9::jsonb, $10::text
           )`,
          [access.tenantId, access.workspaceId, runtimeId, input.grantId,
            taskId, correlationId, input.idempotencyKey, payloadBytes, payload, payloadSha256],
        );
        const row = created.rows[0] as Record<string, unknown> | undefined;
        if (!row || typeof row.messageId !== "string" || !UUID.test(row.messageId) ||
            typeof row.deliveryId !== "string" || !UUID.test(row.deliveryId) ||
            typeof row.taskId !== "string" || !UUID.test(row.taskId) ||
            typeof row.correlationId !== "string" || !UUID.test(row.correlationId) ||
            typeof row.expiresAt !== "string" || !Number.isFinite(Date.parse(row.expiresAt)) ||
            typeof row.created !== "boolean" || typeof row.replayed !== "boolean") {
          throw new Error("Axiom task enqueue returned an invalid result.");
        }
        return { kind: "created" as const, row };
      },
    );
    if (result.kind === "forbidden") return privateJson({ error: "Only workspace owners and admins can submit Axiom tasks." }, { status: 403 });
    return privateJson({ accepted: true, taskId: result.row.taskId, correlationId: result.row.correlationId, idempotencyKey: input.idempotencyKey, messageId: result.row.messageId, deliveryId: result.row.deliveryId, created: result.row.created, replayed: result.row.replayed, expiresAt: new Date(result.row.expiresAt).toISOString() }, { status: result.row.created ? 201 : 200 });
  } catch (error) {
    const mapped = tenantError(error);
    if (mapped) return mapped;
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "An active workspace owner/admin and receive grant are required." }, { status: 403 });
    if (code === "22023") return privateJson({ error: "The Axiom task is invalid." }, { status: 400 });
    if (code === "23505") return privateJson({ error: "The task idempotency key conflicts with an earlier request." }, { status: 409 });
    if (code === "55000") return privateJson({ error: "The Axiom runtime must be active and paired with this workspace." }, { status: 409 });
    return privateJson({ error: "The Axiom task could not be queued." }, { status: 503 });
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string; runtimeId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) return privateJson({ error: "This request was not accepted." }, { status: 403 });
  const { workspaceId, runtimeId } = await context.params;
  const taskId = new URL(request.url).searchParams.get("taskId") ?? "";
  if (!UUID.test(workspaceId) || !UUID.test(runtimeId) || !UUID.test(taskId)) {
    return privateJson({ error: "Valid workspace, runtime, and task identifiers are required." }, { status: 400 });
  }
  const auth = await authenticate(request);
  if ("response" in auth && auth.response) return auth.response;

  try {
    const result = await withAuthenticatedWorkspaceTransaction(
      { userSubject: auth.identity.userSubject, tenantId: request.headers.get(TENANT_HEADER), workspaceId },
      async (client, access) => {
        if (access.role !== "owner" && access.role !== "admin") return { kind: "forbidden" as const };
        const selected = await client.query(
          `SELECT task_id::text AS "taskId", correlation_id::text AS "correlationId",
                  status, output, error, model, runtime_version AS "runtimeVersion",
                  completed_at AS "completedAt"
           FROM axiom_private.operator_get_task_result($1::uuid, $2::uuid, $3::uuid, $4::uuid)`,
          [access.tenantId, access.workspaceId, runtimeId, taskId],
        );
        return { kind: "selected" as const, row: selected.rows[0] as Record<string, unknown> | undefined };
      },
    );
    if (result.kind === "forbidden") return privateJson({ error: "Only workspace owners and admins can retrieve Axiom task results." }, { status: 403 });
    if (!result.row) return privateJson({ error: "The Axiom task was not found." }, { status: 404 });
    return privateJson({ task: result.row }, { status: result.row.status === "succeeded" || result.row.status === "failed" ? 200 : result.row.status === "expired" ? 410 : 202 });
  } catch (error) {
    const mapped = tenantError(error);
    if (mapped) return mapped;
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "An active workspace owner/admin is required." }, { status: 403 });
    return privateJson({ error: "The Axiom task result could not be retrieved." }, { status: 503 });
  }
}
