import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { cancelLocalWorkerJob } from "../../../../../../src/db/local-worker-jobs.js";
import { withAuthenticatedTenantTransaction } from "../../../../../../src/db/tenant-transaction";
import { setDatabaseTransactionIdentityContext } from "../../../../../../src/db/transaction";
import { TenantSelectionError } from "../../../../../../src/web/tenant-context";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

function tenantError(error: unknown): Response | null {
  if (!(error instanceof TenantSelectionError)) return null;
  const status = error.code === "tenant_selection_required" ? 409
    : error.code === "invalid_tenant" ? 400 : 403;
  return privateJson({ error: error.message, code: error.code }, { status });
}

/** Owner/admin cancellation for one queued or leased local worker job. */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; jobId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }

  let identity;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const invalid = error instanceof Error && error.message.includes("invalid or expired");
    return privateJson(
      { error: invalid ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." },
      { status: invalid ? 401 : 503 },
    );
  }
  if (!identity) return privateJson({ error: "Sign in to continue." }, { status: 401 });

  const { workspaceId, jobId } = await context.params;
  if (!UUID_PATTERN.test(workspaceId) || !UUID_PATTERN.test(jobId)) {
    return privateJson({ error: "Valid workspace and job identifiers are required." }, { status: 400 });
  }

  try {
    const result = await withAuthenticatedTenantTransaction(
      { userSubject: identity.userSubject, tenantId: request.headers.get(TENANT_HEADER) },
      async (client, membership) => {
        if (membership.role !== "owner" && membership.role !== "admin") {
          return { kind: "forbidden" as const };
        }
        await setDatabaseTransactionIdentityContext(client, {
          kind: "tenant",
          userSubject: identity.userSubject,
          tenantId: membership.tenantId,
          workspaceId,
        });
        return cancelLocalWorkerJob(client, {
          tenantId: membership.tenantId,
          workspaceId,
          jobId,
          actorSubject: identity.userSubject,
        });
      },
    );

    if (result.kind === "forbidden") {
      return privateJson({ error: "Only tenant owners and admins can cancel worker jobs." }, { status: 403 });
    }
    if (result.kind === "not-found") {
      return privateJson({ error: "Worker job not found in this workspace." }, { status: 404 });
    }
    if (result.kind === "already-terminal") {
      return privateJson({ error: "The worker job is already terminal." }, { status: 409 });
    }
    return privateJson({ jobId, status: "cancelled" });
  } catch (error) {
    return tenantError(error) ?? privateJson({ error: "The worker job could not be cancelled." }, { status: 503 });
  }
}
