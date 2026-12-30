import { withAuthenticatedWorkspaceTransaction } from "../../../../../../../src/db/workspace-transaction.js";
import {
  authenticateAxiomOperator,
  operatorDatabaseError,
  operatorPrivateJson,
  operatorSameOriginOrNativeBearer,
  operatorTenantError,
} from "../../../../../../../src/axiom/operator-http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Pause the runtime globally, revoke its grants and fence in-flight mailbox work. */
export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; runtimeId: string }> },
): Promise<Response> {
  if (!operatorSameOriginOrNativeBearer(request)) {
    return operatorPrivateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const { workspaceId, runtimeId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(runtimeId)) {
    return operatorPrivateJson({ error: "Valid workspace and runtime identifiers are required." }, { status: 400 });
  }
  const auth = await authenticateAxiomOperator(request);
  if ("response" in auth) return auth.response;

  try {
    const result = await withAuthenticatedWorkspaceTransaction(
      {
        userSubject: auth.identity.userSubject,
        tenantId: request.headers.get(TENANT_HEADER),
        workspaceId,
      },
      async (client, access) => {
        if (access.role !== "owner" && access.role !== "admin") return { kind: "forbidden" as const };
        const changed = await client.query(
          `SELECT runtime_id::text AS "runtimeId", status
           FROM axiom_private.operator_pause_runtime($1::uuid, $2::uuid, $3::uuid)`,
          [access.tenantId, access.workspaceId, runtimeId],
        );
        const row = changed.rows[0] as Record<string, unknown> | undefined;
        if (!row || row.runtimeId !== runtimeId || row.status !== "paused") {
          throw new Error("Axiom runtime lifecycle operation returned an invalid result.");
        }
        return { kind: "changed" as const, runtimeId, status: row.status };
      },
    );
    if (result.kind === "forbidden") {
      return operatorPrivateJson({ error: "Only the original pairing owner/admin can pause this runtime." }, { status: 403 });
    }
    return operatorPrivateJson({ paused: true, runtime: result }, { status: 200 });
  } catch (error) {
    const mapped = operatorTenantError(error);
    if (mapped) return mapped;
    return operatorDatabaseError(error, "The Axiom runtime state could not be changed.");
  }
}
