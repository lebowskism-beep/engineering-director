import { authenticateNeonUser } from "../../../src/auth/neon-managed-auth.js";
import { createWorkspaceForUser, WorkspaceProvisioningError } from "../../../src/db/workspace-provisioning.js";
import { listActiveWorkspaces } from "../../../src/db/workspaces.js";
import { withDatabaseTransaction, type DatabaseTransactionClient } from "../../../src/db/transaction.js";
import { parseRepositoryTarget } from "../../../src/security/repository-target.js";
import { resolveActiveTenantForUser, TenantSelectionError } from "../../../src/web/tenant-context.js";

const TENANT_HEADER = "x-engineering-director-tenant";
const IDEMPOTENCY_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sameOrigin(request: Request): boolean {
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
      return { response: Response.json({ error: "Sign in to continue." }, { status: 401 }) };
    }
    return { identity };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return {
      response: Response.json(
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
    return Response.json({ error: error.message, code: error.code }, { status });
  }
  return null;
}

function workspaceErrorResponse(error: unknown): Response | null {
  if (error instanceof WorkspaceProvisioningError) {
    const status = error.code === "invalid_input" ? 400
      : error.code === "not_authorized" ? 403
      : error.code === "idempotency_conflict" || error.code === "workspace_creation_incomplete" ? 409
      : 503;
    return Response.json({ error: error.message, code: error.code }, { status });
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
      const active = await listActiveWorkspaces(
        client,
        membership.tenantId,
        auth.identity.userSubject,
      );
      return active;
    });
    return Response.json({ workspaces });
  } catch (error) {
    return workspaceErrorResponse(error) ??
      Response.json({ error: "Workspaces could not be loaded." }, { status: 503 });
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) {
    return Response.json({ error: "This request was not accepted." }, { status: 403 });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return Response.json({ error: "A JSON request is required." }, { status: 415 });
  }

  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;

  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return Response.json({ error: "A valid request identifier is required." }, { status: 400 });
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 4096) {
      return Response.json({ error: "The request is too large." }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "The request body is invalid." }, { status: 400 });
  }

  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    typeof (body as Record<string, unknown>).repository !== "string"
  ) {
    return Response.json({ error: "A GitHub repository is required." }, { status: 400 });
  }

  let repository: string;
  try {
    repository = parseRepositoryTarget((body as { repository: string }).repository).canonical;
  } catch {
    return Response.json({ error: "Enter a valid GitHub repository URL or owner/repository." }, { status: 400 });
  }

  try {
    const workspace = await withDatabaseTransaction(async (client: DatabaseTransactionClient) => {
      const membership = await resolveActiveTenantForUser(
        client,
        auth.identity.userSubject,
        request.headers.get(TENANT_HEADER),
      );
      return createWorkspaceForUser(client, {
        tenantId: membership.tenantId,
        userSubject: auth.identity.userSubject,
        requestKey: `web-${idempotencyKey}`,
        repository,
      });
    });
    return Response.json({ workspace }, { status: workspace.created ? 201 : 200 });
  } catch (error) {
    return workspaceErrorResponse(error) ??
      Response.json({ error: "The workspace could not be created." }, { status: 503 });
  }
}
