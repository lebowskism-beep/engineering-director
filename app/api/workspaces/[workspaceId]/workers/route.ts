import { authenticateNeonUser } from "../../../../../src/auth/neon-managed-auth";
import { withAuthenticatedTenantTransaction } from "../../../../../src/db/tenant-transaction";
import { setDatabaseTransactionIdentityContext } from "../../../../../src/db/transaction";
import { TenantSelectionError } from "../../../../../src/web/tenant-context";
import { localWorkerPublicKeyFingerprint } from "../../../../../src/sandbox/local-worker-pairing.js";

const TENANT_HEADER = "x-engineering-director-tenant";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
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
                  capabilities, public_key_pem AS "publicKeyPem", status, paired_at AS "pairedAt",
                  last_seen_at AS "lastSeenAt", revoked_at AS "revokedAt"
           FROM app.local_workers
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
           ORDER BY paired_at DESC, id ASC`,
          [membership.tenantId, workspaceId],
        );
        return result.rows.map((row) => {
          const { publicKeyPem, ...worker } = row as Record<string, unknown> & { publicKeyPem: string };
          return { ...worker, publicKeyFingerprint: localWorkerPublicKeyFingerprint(publicKeyPem) };
        });
      },
    );
    return privateJson({ workers });
  } catch (error) {
    return tenantError(error) ?? privateJson({ error: "Paired workers could not be loaded." }, { status: 503 });
  }
}

export async function POST(_request: Request, _context: { params: Promise<{ workspaceId: string }> }): Promise<Response> {
  return privateJson(
    { error: "Direct worker registration is disabled. Use the proof-of-possession pairing flow." },
    { status: 410 },
  );
}
