import { createPublicKey, randomUUID } from "node:crypto";
import { authenticateNeonUser } from "../../../../../src/auth/neon-managed-auth";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../src/security/read-bounded-request-text.js";
import { withAuthenticatedTenantTransaction } from "../../../../../src/db/tenant-transaction";
import { setDatabaseTransactionIdentityContext } from "../../../../../src/db/transaction";
import { TenantSelectionError } from "../../../../../src/web/tenant-context";

const TENANT_HEADER = "x-engineering-director-tenant";
const WORKER_LABEL_MAX = 80;

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

function sameOriginOrNativeBearer(request: Request): boolean {
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  if (/^Bearer\\s+[^\\s]+$/i.test(authorization)) return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function validWorkspaceId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function authenticate(request: Request) {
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

function tenantError(error: unknown): Response | null {
  if (!(error instanceof TenantSelectionError)) return null;
  const status = error.code === "tenant_selection_required" ? 409
    : error.code === "invalid_tenant" ? 400 : 403;
  return privateJson({ error: error.message, code: error.code }, { status });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
): Promise<Response> {
  const auth = await authenticate(request);
  if (auth.response) return auth.response;
  const { workspaceId } = await context.params;
  if (!validWorkspaceId(workspaceId)) {
    return privateJson({ error: "A valid workspace identifier is required." }, { status: 400 });
  }

  try {
    const workers = await withAuthenticatedTenantTransaction(
      { userSubject: auth.identity.userSubject, tenantId: request.headers.get(TENANT_HEADER) },
      async (client, membership) => {
        await setDatabaseTransactionIdentityContext(client, {
          kind: "tenant",
          userSubject: auth.identity.userSubject,
          tenantId: membership.tenantId,
          workspaceId,
        });
        const result = await client.query(
          `SELECT id AS "workerId", label, key_id AS "keyId",
                  capabilities, status, paired_at AS "pairedAt",
                  last_seen_at AS "lastSeenAt", revoked_at AS "revokedAt"
           FROM app.local_workers
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
           ORDER BY paired_at DESC, id ASC`,
          [membership.tenantId, workspaceId],
        );
        return result.rows;
      },
    );
    return privateJson({ workers });
  } catch (error) {
    return tenantError(error) ?? privateJson({ error: "Paired workers could not be loaded." }, { status: 503 });
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }
  const auth = await authenticate(request);
  if (auth.response) return auth.response;
  const { workspaceId } = await context.params;
  if (!validWorkspaceId(workspaceId)) {
    return privateJson({ error: "A valid workspace identifier is required." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = JSON.parse(await readBoundedRequestText(request, 8192));
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return privateJson({ error: "Worker registration details are required." }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  if (
    typeof input.label !== "string" ||
    input.label.trim() !== input.label ||
    input.label.length < 1 ||
    input.label.length > WORKER_LABEL_MAX ||
    /[\\u0000-\\u001f\\u007f]/.test(input.label) ||
    typeof input.publicKeyPem !== "string" ||
    input.publicKeyPem.length < 100 ||
    input.publicKeyPem.length > 512
  ) {
    return privateJson({ error: "A valid worker label and Ed25519 public key are required." }, { status: 400 });
  }

  let publicKeyPem: string;
  try {
    const key = createPublicKey(input.publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") {
      return privateJson({ error: "The worker public key must use Ed25519." }, { status: 400 });
    }
    publicKeyPem = key.export({ type: "spki", format: "pem" }).toString();
  } catch {
    return privateJson({ error: "The worker public key is invalid." }, { status: 400 });
  }

  const workerId = randomUUID();
  const keyId = randomUUID().replaceAll("-", "");
  try {
    const result = await withAuthenticatedTenantTransaction(
      { userSubject: auth.identity.userSubject, tenantId: request.headers.get(TENANT_HEADER) },
      async (client, membership) => {
        if (membership.role !== "owner" && membership.role !== "admin") {
          return { kind: "forbidden" as const };
        }
        await setDatabaseTransactionIdentityContext(client, {
          kind: "tenant",
          userSubject: auth.identity.userSubject,
          tenantId: membership.tenantId,
          workspaceId,
        });
        const workspace = await client.query(
          `SELECT id FROM app.workspaces
           WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'active'`,
          [membership.tenantId, workspaceId],
        );
        if (workspace.rowCount !== 1) return { kind: "not-found" as const };

        await client.query(
          `INSERT INTO app.local_workers (
             id, tenant_id, workspace_id, paired_by_subject,
             label, key_id, public_key_pem, capabilities
           ) VALUES (
             $1::uuid, $2::uuid, $3::uuid, $4,
             $5, $6, $7, ARRAY['node_builtin_tests']::text[]
           )`,
          [workerId, membership.tenantId, workspaceId, auth.identity.userSubject,
            input.label, keyId, publicKeyPem],
        );
        await client.query(
          `INSERT INTO app.audit_events (
             tenant_id, actor_subject, workspace_id, event_type, details
           ) VALUES (
             $1::uuid, $2, $3::uuid, 'worker.registered',
             jsonb_build_object(
               'workerId', $4::text,
               'label', $5::text,
               'keyId', $6::text,
               'capability', 'node_builtin_tests'
             )
           )`,
          [membership.tenantId, auth.identity.userSubject, workspaceId, workerId, input.label, keyId],
        );
        return { kind: "created" as const };
      },
    );

    if (result.kind === "forbidden") {
      return privateJson({ error: "Only workspace owners and admins can register workers." }, { status: 403 });
    }
    if (result.kind === "not-found") {
      return privateJson({ error: "Active workspace not found in the selected organization." }, { status: 404 });
    }
    return privateJson({
      worker: {
        workerId,
        label: input.label,
        keyId,
        capabilities: ["node_builtin_tests"],
        status: "active",
      },
    }, { status: 201 });
  } catch (error) {
    return tenantError(error) ?? privateJson({ error: "The worker could not be registered." }, { status: 503 });
  }
}
