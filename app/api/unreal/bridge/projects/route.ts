import { authenticateNeonUser } from "../../../../../src/auth/neon-managed-auth";
import { findActiveTenantMembership, isValidTenantId } from "../../../../../src/db/tenant-memberships";
import { withDatabaseTransaction } from "../../../../../src/db/transaction";
import { listActiveUnrealBridgeProjects } from "../../../../../src/db/unreal-bridge";

const TENANT_HEADER = "x-engineering-director-tenant";

function response(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, {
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

/** List active Unreal project metadata and capability-grant counts for tenant owners/admins. */
export async function GET(request: Request): Promise<Response> {
  if (!sameOriginWhenPresent(request)) return response({ error: "Request rejected." }, 403);

  let identity: { userSubject: string } | null;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const unauthorized = message.includes("invalid or expired");
    return response(
      { error: unauthorized ? "Sign-in has expired." : "Sign-in verification is unavailable." },
      unauthorized ? 401 : 503,
    );
  }
  if (!identity) return response({ error: "Sign in to view registered Unreal projects." }, 401);

  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) {
    return response({ error: "Select a valid tenant." }, 400);
  }

  try {
    const result = await withDatabaseTransaction(async (client) => {
      const membership = await findActiveTenantMembership(client, tenantId, identity.userSubject);
      if (!membership || (membership.role !== "owner" && membership.role !== "admin")) {
        return { authorized: false as const, projects: [] as const };
      }
      const projects = await listActiveUnrealBridgeProjects(client, tenantId);
      return { authorized: true as const, projects };
    });
    if (!result.authorized) {
      return response({ error: "Only tenant owners and admins can view registered Unreal projects." }, 403);
    }
    return response({ projects: result.projects, limit: 200 });
  } catch {
    return response({ error: "Project inventory is temporarily unavailable." }, 503);
  }
}
