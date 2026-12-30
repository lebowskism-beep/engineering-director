import { withAuthenticatedWorkspaceTransaction } from "../../../../../../../../../src/db/workspace-transaction.js";
import {
  authenticateAxiomOperator,
  operatorDatabaseError,
  operatorPrivateJson,
  operatorSameOriginOrNativeBearer,
  operatorTenantError,
} from "../../../../../../../../../src/axiom/operator-http.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;

function parseConfirmation(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 1 && record.confirm === "retire";
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; runtimeId: string; keyId: string }> },
): Promise<Response> {
  if (!operatorSameOriginOrNativeBearer(request)) {
    return operatorPrivateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const { workspaceId, runtimeId, keyId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(runtimeId) || !KEY_ID.test(keyId)) {
    return operatorPrivateJson({ error: "Valid workspace, runtime and key identifiers are required." }, { status: 400 });
  }
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return operatorPrivateJson({ error: "An explicit JSON key-retirement confirmation is required." }, { status: 415 });
  }
  let bodyText: string;
  try {
    bodyText = await readBoundedRequestText(request, 1_024);
  } catch (error) {
    return operatorPrivateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return operatorPrivateJson({ error: "Explicit key-retirement confirmation is required." }, { status: 400 });
  }
  if (!parseConfirmation(parsed)) {
    return operatorPrivateJson({ error: 'Send {"confirm":"retire"} to confirm key retirement.' }, { status: 400 });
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
        const retired = await client.query(
          `SELECT runtime_id::text AS "runtimeId", key_id AS "keyId", status
           FROM axiom_private.operator_retire_runtime_key($1::uuid, $2::uuid, $3::uuid, $4::text)`,
          [access.tenantId, access.workspaceId, runtimeId, keyId],
        );
        const row = retired.rows[0] as Record<string, unknown> | undefined;
        if (!row || row.runtimeId !== runtimeId || row.keyId !== keyId || row.status !== "retired") {
          throw new Error("Axiom key retirement returned an invalid result.");
        }
        return { kind: "retired" as const, runtimeId, keyId, status: row.status };
      },
    );
    if (result.kind === "forbidden") {
      return operatorPrivateJson({ error: "Only the original pairing owner/admin can retire this runtime key." }, { status: 403 });
    }
    return operatorPrivateJson({ retired: true, key: result }, { status: 200 });
  } catch (error) {
    const mapped = operatorTenantError(error);
    if (mapped) return mapped;
    return operatorDatabaseError(error, "The Axiom runtime key could not be retired.");
  }
}
