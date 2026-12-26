import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth";
import {
  findActiveTenantMembership,
  isValidTenantId,
} from "../../../../src/db/tenant-memberships";
import { withDatabaseTransactionContext } from "../../../../src/db/transaction";
import {
  createVerifiedLocalAgentModelSelection,
  isLocalModelRoutingEnabled,
} from "../../../../src/ai/local-model-provider";

const TENANT_HEADER = "x-engineering-director-tenant";

function errorResponse(message: string, status: number): Response {
  return Response.json({ error: message }, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function sameOriginWhenPresent(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

/**
 * Reports whether this authenticated tenant can use the operator-configured
 * local model. It exposes no endpoint, credentials, or model identifier.
 */
export async function GET(request: Request): Promise<Response> {
  if (!sameOriginWhenPresent(request)) {
    return errorResponse("This request was not accepted.", 403);
  }

  let identity: { userSubject: string } | null;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const unauthorized = message.includes("invalid or expired");
    return errorResponse(
      unauthorized
        ? "Your sign-in has expired. Sign in again."
        : "Sign-in verification is temporarily unavailable.",
      unauthorized ? 401 : 503,
    );
  }
  if (!identity) return errorResponse("Sign in to inspect local model availability.", 401);

  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) {
    return errorResponse("Select a valid tenant before checking local model availability.", 400);
  }

  try {
    const membership = await withDatabaseTransactionContext(
      { kind: "subject", userSubject: identity.userSubject },
      (client) => findActiveTenantMembership(client, tenantId, identity.userSubject),
    );
    if (!membership) return errorResponse("You do not have access to the selected tenant.", 403);
  } catch {
    return errorResponse("Tenant access could not be verified.", 503);
  }

  if (!isLocalModelRoutingEnabled()) {
    return Response.json(
      { mode: "off", available: false, reason: "local_routing_not_selected" },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  try {
    await createVerifiedLocalAgentModelSelection();
    return Response.json(
      { mode: "local", available: true },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return Response.json(
      { mode: "local", available: false, reason: "local_runtime_unavailable" },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
