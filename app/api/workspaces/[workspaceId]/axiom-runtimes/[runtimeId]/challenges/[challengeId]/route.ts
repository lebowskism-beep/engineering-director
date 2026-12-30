import { withAuthenticatedWorkspaceTransaction } from "../../../../../../../../../src/db/workspace-transaction.js";
import {
  authenticateAxiomOperator,
  operatorDatabaseError,
  operatorPrivateJson,
  operatorSameOriginOrNativeBearer,
  operatorTenantError,
} from "../../../../../../../../../src/axiom/operator-http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Re-exports the exact pending challenge to its original verified operator after a browser restart. */
export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string; runtimeId: string; challengeId: string }> },
): Promise<Response> {
  if (!operatorSameOriginOrNativeBearer(request)) {
    return operatorPrivateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const { workspaceId, runtimeId, challengeId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(runtimeId) || !UUID.test(challengeId)) {
    return operatorPrivateJson({ error: "Valid workspace, runtime and challenge identifiers are required." }, { status: 400 });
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
        const found = await client.query(
          `SELECT challenge_id::text AS "challengeId",
                  runtime_id::text AS "runtimeId",
                  tenant_id::text AS "tenantId",
                  workspace_id::text AS "workspaceId",
                  approved_by_subject AS "approvedBySubject",
                  key_id AS "keyId",
                  challenge_bytes AS "challengeBytes",
                  expires_at::text AS "expiresAt",
                  public_key_pem AS "publicKeyPem",
                  fingerprint_sha256 AS "fingerprintSha256"
           FROM axiom_private.operator_get_pairing_challenge($1::uuid, $2::uuid, $3::uuid)`,
          [access.tenantId, access.workspaceId, challengeId],
        );
        const row = found.rows[0] as Record<string, unknown> | undefined;
        const expiresAt = row && typeof row.expiresAt === "string" ? new Date(row.expiresAt) : null;
        if (!row || row.challengeId !== challengeId || row.runtimeId !== runtimeId ||
            row.tenantId !== access.tenantId || row.workspaceId !== access.workspaceId ||
            typeof row.approvedBySubject !== "string" || typeof row.keyId !== "string" ||
            !(row.challengeBytes instanceof Uint8Array) || !expiresAt ||
            !Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now() ||
            typeof row.publicKeyPem !== "string" ||
            typeof row.fingerprintSha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.fingerprintSha256)) {
          throw new Error("Axiom pairing challenge lookup returned an invalid result.");
        }
        return {
          kind: "found" as const,
          challenge: {
            challengeId,
            runtimeId,
            tenantId: access.tenantId,
            workspaceId: access.workspaceId,
            approvedBySubject: row.approvedBySubject,
            keyId: row.keyId,
            challenge: Buffer.from(row.challengeBytes).toString("base64url"),
            expiresAt: expiresAt.toISOString(),
            fingerprintSha256: row.fingerprintSha256,
            status: "pending",
          },
        };
      },
    );
    if (result.kind === "forbidden") {
      return operatorPrivateJson({ error: "Only workspace owners and admins can retrieve Axiom pairing challenges." }, { status: 403 });
    }
    return operatorPrivateJson({ pairingChallenge: result.challenge }, { status: 200 });
  } catch (error) {
    const mapped = operatorTenantError(error);
    if (mapped) return mapped;
    return operatorDatabaseError(error, "The pending Axiom pairing challenge could not be retrieved.");
  }
}
