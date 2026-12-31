import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../../src/security/read-bounded-request-text.js";
import { withAuthenticatedTenantTransaction } from "../../../../../../src/db/tenant-transaction";
import { setDatabaseTransactionIdentityContext } from "../../../../../../src/db/transaction";
import { revokeLocalWorker } from "../../../../../../src/db/local-worker-jobs.js";
import { TenantSelectionError } from "../../../../../../src/web/tenant-context";

const TENANT_HEADER = "x-engineering-director-tenant";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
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

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function authenticate(request: Request) {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) return { response: privateJson({ error: "Sign in to continue." }, { status: 401 }) };
    if (identity.oauthClientId !== undefined) return { response: privateJson({ error: "External OAuth clients cannot manage local workers." }, { status: 403 }) };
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

async function updateWorker(
  request: Request,
  context: { params: Promise<{ workspaceId: string; workerId: string }> },
  action: "pause" | "resume" | "revoke",
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const auth = await authenticate(request);
  if (auth.response) return auth.response;
  const { workspaceId, workerId } = await context.params;
  if (!validUuid(workspaceId) || !validUuid(workerId)) {
    return privateJson({ error: "Valid workspace and worker identifiers are required." }, { status: 400 });
  }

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
        if (action === "revoke") {
          const revoked = await revokeLocalWorker(client, {
            tenantId: membership.tenantId,
            workspaceId,
            workerId,
            actorSubject: auth.identity.userSubject,
          });
          if (revoked.kind === "not-found") return { kind: "not-found" as const };
          if (revoked.kind === "retryable-conflict") return { kind: "retryable-conflict" as const };
          return { kind: "revoked" as const };
        }
        const selected = await client.query(
          `SELECT status FROM app.local_workers
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid AND id = $3::uuid
           FOR UPDATE`,
          [membership.tenantId, workspaceId, workerId],
        );
        const row = selected.rows[0] as { status?: unknown } | undefined;
        if (!row) return { kind: "not-found" as const };
        if (row.status === "revoked") return { kind: "conflict" as const };
        if (row.status !== "active" && row.status !== "paused") {
          return { kind: "conflict" as const };
        }

        const nextStatus = action === "pause" ? "paused" : "active";
        if (row.status === nextStatus) return { kind: "updated" as const, status: nextStatus };
        const updated = await client.query(
          `UPDATE app.local_workers
           SET status = $4,
               revoked_at = CASE WHEN $4 = 'revoked' THEN now() ELSE NULL END
           WHERE tenant_id = $1::uuid
             AND workspace_id = $2::uuid
             AND id = $3::uuid
             AND status <> 'revoked'
           RETURNING status`,
          [membership.tenantId, workspaceId, workerId, nextStatus],
        );
        if (updated.rowCount !== 1) return { kind: "conflict" as const };
        await client.query(
          `INSERT INTO app.audit_events (
             tenant_id, actor_subject, workspace_id, event_type, details
           ) VALUES (
             $1::uuid, $2, $3::uuid, $4,
             jsonb_build_object('workerId', $5::text, 'previousStatus', $6::text, 'status', $7::text)
           )`,
          [
            membership.tenantId,
            auth.identity.userSubject,
            workspaceId,
            action === "pause" ? "worker.paused" : "worker.resumed",
            workerId,
            row.status,
            nextStatus,
          ],
        );
        return { kind: "updated" as const, status: nextStatus };
      },
      action === "revoke" ? { isolationLevel: "READ COMMITTED" } : undefined,
    );

    if (result.kind === "forbidden") return privateJson({ error: "Only workspace owners and admins can manage workers." }, { status: 403 });
    if (result.kind === "not-found") return privateJson({ error: "Worker not found in this workspace." }, { status: 404 });
    if (result.kind === "conflict") return privateJson({ error: "A revoked worker cannot be reactivated or changed." }, { status: 409 });
    if (result.kind === "retryable-conflict") return privateJson({ error: "The worker changed during revocation. Retry the request." }, { status: 409 });
    return privateJson({ workerId, status: result.kind === "revoked" ? "revoked" : result.status });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
    if (action === "revoke" && (code === "40001" || code === "40P01" || code === "55P03")) {
      return privateJson(
        { error: "The worker changed during revocation. Retry the request.", code: "retryable_transaction_conflict" },
        { status: 409 },
      );
    }
    return tenantError(error) ?? privateJson({ error: "The worker could not be updated." }, { status: 503 });
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ workspaceId: string; workerId: string }> },
): Promise<Response> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }
  let body: unknown;
  try {
    body = JSON.parse(await readBoundedRequestText(request, 1024));
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }
  if (
    typeof body !== "object" || body === null || Array.isArray(body) ||
    ((body as Record<string, unknown>).status !== "active" &&
      (body as Record<string, unknown>).status !== "paused")
  ) {
    return privateJson({ error: "Worker status must be active or paused." }, { status: 400 });
  }
  return updateWorker(request, context, (body as { status: "active" | "paused" }).status === "active" ? "resume" : "pause");
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; workerId: string }> },
): Promise<Response> {
  return updateWorker(request, context, "revoke");
}
