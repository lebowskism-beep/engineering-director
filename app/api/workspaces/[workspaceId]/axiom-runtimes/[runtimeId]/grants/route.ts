import { authenticateNeonUser } from "../../../../../../../src/auth/neon-managed-auth.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../../../../src/db/workspace-transaction.js";
import { TenantSelectionError } from "../../../../../../../src/web/tenant-context.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_CAPABILITIES = new Set(["message.send", "message.receive"]);
const MAX_GRANT_TTL_MS = 365 * 24 * 60 * 60 * 1000;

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
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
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
      return { response: privateJson({ error: "External OAuth clients cannot manage Axiom runtimes." }, { status: 403 }) };
    }
    return { identity };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return {
      response: privateJson(
        { error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." },
        { status },
      ),
    };
  }
}

function parseBody(value: unknown): { capabilities: string[]; expiresAt: string } | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "capabilities" && key !== "expiresAt")) return null;
  if (!Array.isArray(record.capabilities) || record.capabilities.length < 1 ||
      record.capabilities.length > 2 ||
      record.capabilities.some((item) => typeof item !== "string" || !ALLOWED_CAPABILITIES.has(item)) ||
      new Set(record.capabilities).size !== record.capabilities.length ||
      typeof record.expiresAt !== "string" || !Number.isFinite(Date.parse(record.expiresAt))) return null;
  const expiry = Date.parse(record.expiresAt);
  if (expiry <= Date.now() || expiry > Date.now() + MAX_GRANT_TTL_MS) return null;
  return { capabilities: record.capabilities as string[], expiresAt: new Date(expiry).toISOString() };
}

/** Explicitly grants only the selected Axiom mailbox capabilities to one workspace. */
export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; runtimeId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const { workspaceId, runtimeId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(runtimeId)) {
    return privateJson({ error: "Valid workspace and runtime identifiers are required." }, { status: 400 });
  }
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }

  let bodyText: string;
  try {
    bodyText = await readBoundedRequestText(request, 2_048);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return privateJson({ error: "The Axiom workspace grant request is invalid." }, { status: 400 });
  }
  const input = parseBody(parsed);
  if (!input) return privateJson({ error: "The Axiom workspace grant request does not match the supported schema." }, { status: 400 });

  const auth = await authenticate(request);
  if ("response" in auth && auth.response !== undefined) return auth.response;

  try {
    const result = await withAuthenticatedWorkspaceTransaction(
      {
        userSubject: auth.identity.userSubject,
        tenantId: request.headers.get(TENANT_HEADER),
        workspaceId,
      },
      async (client, access) => {
        if (access.role !== "owner" && access.role !== "admin") return { kind: "forbidden" as const };
        const created = await client.query(
          `SELECT grant_id::text AS "grantId",
                  runtime_id::text AS "runtimeId",
                  tenant_id::text AS "tenantId",
                  workspace_id::text AS "workspaceId",
                  capabilities,
                  approved_by_subject AS "approvedBySubject",
                  status,
                  expires_at::text AS "expiresAt"
           FROM axiom_private.operator_create_workspace_grant(
             $1::uuid, $2::uuid, $3::uuid, $4::text[], $5::timestamptz
           )`,
          [access.tenantId, access.workspaceId, runtimeId, input.capabilities, input.expiresAt],
        );
        const row = created.rows[0] as Record<string, unknown> | undefined;
        if (!row || typeof row.grantId !== "string" || !UUID.test(row.grantId) ||
            row.runtimeId !== runtimeId || row.tenantId !== access.tenantId ||
            row.workspaceId !== access.workspaceId || row.status !== "active" ||
            !Array.isArray(row.capabilities) ||
            typeof row.approvedBySubject !== "string" ||
            typeof row.expiresAt !== "string" || !Number.isFinite(Date.parse(row.expiresAt))) {
          throw new Error("Axiom workspace grant returned an invalid result.");
        }
        return { kind: "created" as const, grant: row };
      },
    );
    if (result.kind === "forbidden") {
      return privateJson({ error: "Only workspace owners and admins can approve Axiom workspace grants." }, { status: 403 });
    }
    return privateJson({ granted: true, grant: result.grant }, { status: 201 });
  } catch (error) {
    const mapped = tenantError(error);
    if (mapped) return mapped;
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "An active workspace owner or admin is required." }, { status: 403 });
    if (code === "22023") return privateJson({ error: "The Axiom workspace grant request is invalid." }, { status: 400 });
    if (code === "55000") return privateJson({ error: "The runtime must be paired and active, and an existing grant must be revoked before changing its capabilities or expiry." }, { status: 409 });
    if (code === "P0002") return privateJson({ error: "The Axiom runtime was not found." }, { status: 404 });
    return privateJson({ error: "The Axiom workspace grant could not be created." }, { status: 503 });
  }
}
