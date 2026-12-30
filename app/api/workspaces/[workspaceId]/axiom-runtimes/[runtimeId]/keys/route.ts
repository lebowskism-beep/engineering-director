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

export async function GET(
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
        const listed = await client.query(
          `SELECT key_id AS "keyId",
                  fingerprint_sha256 AS "fingerprintSha256",
                  status,
                  created_at::text AS "createdAt",
                  retired_at::text AS "retiredAt",
                  revoked_at::text AS "revokedAt"
           FROM axiom_private.operator_list_runtime_keys($1::uuid, $2::uuid, $3::uuid)`,
          [access.tenantId, access.workspaceId, runtimeId],
        );
        const keys = listed.rows.map((value) => {
          if (value === null || typeof value !== "object" || Array.isArray(value)) {
            throw new Error("Axiom key status returned a non-object row.");
          }
          const row = value as Record<string, unknown>;
          if (typeof row.keyId !== "string" || typeof row.fingerprintSha256 !== "string" ||
              !/^[0-9a-f]{64}$/.test(row.fingerprintSha256) ||
              typeof row.status !== "string" || !["pending", "active", "retired", "revoked"].includes(row.status) ||
              typeof row.createdAt !== "string" ||
              (row.retiredAt !== null && row.retiredAt !== undefined && typeof row.retiredAt !== "string")) {
            throw new Error("Axiom key status returned an invalid row.");
          }
          return {
            keyId: row.keyId,
            fingerprintSha256: row.fingerprintSha256,
            status: row.status,
            createdAt: row.createdAt,
            retiredAt: row.retiredAt,
            revokedAt: row.revokedAt,
          };
        });
        return { kind: "listed" as const, keys };
      },
    );
    if (result.kind === "forbidden") {
      return operatorPrivateJson({ error: "Only workspace owners and admins can view Axiom runtime keys." }, { status: 403 });
    }
    return operatorPrivateJson({ keys: result.keys }, { status: 200 });
  } catch (error) {
    const mapped = operatorTenantError(error);
    if (mapped) return mapped;
    return operatorDatabaseError(error, "Axiom runtime keys could not be loaded.");
  }
}
