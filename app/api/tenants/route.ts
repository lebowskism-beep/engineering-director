import { authenticateNeonUser } from "../../../src/auth/neon-managed-auth.js";
import { createTenantForUser } from "../../../src/db/tenant-provisioning.js";
import { withDatabaseTransaction, type DatabaseTransactionClient } from "../../../src/db/transaction.js";

const FIRST_PERSONAL_TENANT_REQUEST_KEY = "first-personal-tenant-v1";
const FIRST_PERSONAL_TENANT_NAME = "Personal workspace";

interface TenantOption {
  tenantId: string;
  name: string;
  role: "owner" | "admin" | "member" | "viewer";
}

async function readTenantOptions(
  client: DatabaseTransactionClient,
  userSubject: string,
): Promise<TenantOption[]> {
  const result = await client.query(
    `SELECT
       tenant.id AS "tenantId",
       tenant.name,
       membership.role
     FROM app.tenant_memberships AS membership
     INNER JOIN app.tenants AS tenant
       ON tenant.id = membership.tenant_id
     WHERE membership.user_subject = $1
       AND membership.status = 'active'
       AND tenant.status = 'active'
     ORDER BY membership.created_at ASC, membership.tenant_id ASC
     FOR SHARE OF membership, tenant`,
    [userSubject],
  );

  return result.rows.map((value) => {
    const row = value as Record<string, unknown>;
    if (
      typeof row.tenantId !== "string" ||
      typeof row.name !== "string" ||
      !["owner", "admin", "member", "viewer"].includes(String(row.role))
    ) {
      throw new Error("Tenant lookup returned an invalid record.");
    }
    return {
      tenantId: row.tenantId,
      name: row.name,
      role: row.role as TenantOption["role"],
    };
  });
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

async function identityOrResponse(request: Request) {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) {
      return { response: Response.json({ error: "Sign in to continue." }, { status: 401 }) };
    }
    return { identity };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return {
      response: Response.json(
        { error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." },
        { status },
      ),
    };
  }
}

export async function GET(request: Request): Promise<Response> {
  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;
  try {
    const tenants = await withDatabaseTransaction((client) =>
      readTenantOptions(client, auth.identity.userSubject),
    );
    return Response.json({ tenants });
  } catch {
    return Response.json({ error: "Organizations could not be loaded." }, { status: 503 });
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) {
    return Response.json({ error: "This request was not accepted." }, { status: 403 });
  }
  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;

  try {
    const tenants = await withDatabaseTransaction(async (client) => {
      const existing = await readTenantOptions(client, auth.identity.userSubject);
      if (existing.length > 0) return existing;

      await createTenantForUser(client, {
        userSubject: auth.identity.userSubject,
        requestKey: FIRST_PERSONAL_TENANT_REQUEST_KEY,
        name: FIRST_PERSONAL_TENANT_NAME,
      });
      return readTenantOptions(client, auth.identity.userSubject);
    });
    return Response.json({ tenants });
  } catch {
    return Response.json({ error: "Your personal organization could not be created." }, { status: 503 });
  }
}
