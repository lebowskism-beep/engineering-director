import { authenticateNeonUser } from "../../../src/auth/neon-managed-auth";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../src/security/read-bounded-request-text.js";
import { createWorkspaceForUser, WorkspaceProvisioningError } from "../../../src/db/workspace-provisioning";
import { withDatabaseTransaction, type DatabaseTransactionClient } from "../../../src/db/transaction";
import { parseRepositoryTarget } from "../../../src/security/repository-target";
import { resolveActiveTenantForUser, TenantSelectionError } from "../../../src/web/tenant-context";

const TENANT_HEADER = "x-engineering-director-tenant";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}
const IDEMPOTENCY_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Browser cookie-authenticated mutations must be same-origin to prevent CSRF.
 * Native clients authenticate with an explicit bearer token, which is verified
 * by authenticateNeonUser below; native fetch implementations may still attach
 * an Origin header, so Origin alone must not reject a bearer-authenticated call.
 */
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

async function identityOrResponse(request: Request) {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) {
      return { response: privateJson({ error: "Sign in to continue." }, { status: 401 }) };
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

function tenantErrorResponse(error: unknown): Response | null {
  if (error instanceof TenantSelectionError) {
    const status = error.code === "tenant_selection_required" ? 409
      : error.code === "invalid_tenant" ? 400 : 403;
    return privateJson({ error: error.message, code: error.code }, { status });
  }
  return null;
}

function workspaceErrorResponse(error: unknown): Response | null {
  if (error instanceof WorkspaceProvisioningError) {
    const status = error.code === "invalid_input" ? 400
      : error.code === "not_authorized" ? 403
      : error.code === "idempotency_conflict" || error.code === "workspace_creation_incomplete" ? 409
      : 503;
    return privateJson({ error: error.message, code: error.code }, { status });
  }
  return tenantErrorResponse(error);
}

export async function GET(request: Request): Promise<Response> {
  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;
  try {
    const tenantId = request.headers.get(TENANT_HEADER);
    const workspaces = await withDatabaseTransaction(async (client: DatabaseTransactionClient) => {
      const membership = await resolveActiveTenantForUser(
        client,
        auth.identity.userSubject,
        tenantId,
      );
      const result = await client.query(
        `SELECT
           workspace.id AS "workspaceId",
           workspace.repository_url AS "repositoryUrl",
           workspace.status,
           membership.role
         FROM app.workspaces AS workspace
         INNER JOIN app.tenant_memberships AS membership
           ON membership.tenant_id = workspace.tenant_id
         INNER JOIN app.tenants AS tenant
           ON tenant.id = workspace.tenant_id
         WHERE workspace.tenant_id = $1::uuid
           AND membership.user_subject = $2
           AND membership.status = 'active'
           AND tenant.status = 'active'
           AND workspace.status = 'active'
         ORDER BY workspace.created_at ASC, workspace.id ASC
         FOR SHARE OF workspace, membership, tenant`,
        [membership.tenantId, auth.identity.userSubject],
      );
      return result.rows.map((value) => {
        const row = value as Record<string, unknown>;
        if (
          typeof row.workspaceId !== "string" ||
          typeof row.repositoryUrl !== "string" ||
          row.status !== "active" ||
          typeof row.role !== "string"
        ) {
          throw new Error("Workspace lookup returned an invalid record.");
        }
        return {
          tenantId: membership.tenantId,
          workspaceId: row.workspaceId,
          repositoryUrl: row.repositoryUrl,
          status: "active" as const,
          role: row.role,
        };
      });
    });
    return privateJson({ workspaces });
  } catch (error) {
    return workspaceErrorResponse(error) ??
      privateJson({ error: "Workspaces could not be loaded." }, { status: 503 });
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }

  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;

  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return privateJson({ error: "A valid request identifier is required." }, { status: 400 });
  }

  let body: unknown;
  try {
    const raw = await readBoundedRequestText(request, 4096);
    body = JSON.parse(raw);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }

  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    typeof (body as Record<string, unknown>).repository !== "string"
  ) {
    return privateJson({ error: "A GitHub repository is required." }, { status: 400 });
  }

  let repository: string;
  try {
    repository = parseRepositoryTarget((body as { repository: string }).repository).canonical;
  } catch {
    return privateJson({ error: "Enter a valid GitHub repository URL or owner/repository." }, { status: 400 });
  }

  try {
    const workspace = await withDatabaseTransaction(async (client: DatabaseTransactionClient) => {
      const membership = await resolveActiveTenantForUser(
        client,
        auth.identity.userSubject,
        request.headers.get(TENANT_HEADER),
      );
      const created = await createWorkspaceForUser(client, {
        tenantId: membership.tenantId,
        userSubject: auth.identity.userSubject,
        requestKey: `web-${idempotencyKey}`,
        repository,
      });
      return { ...created, role: membership.role };
    });
    return privateJson({ workspace }, { status: workspace.created ? 201 : 200 });
  } catch (error) {
    return workspaceErrorResponse(error) ??
      privateJson({ error: "The workspace could not be created." }, { status: 503 });
  }
}
