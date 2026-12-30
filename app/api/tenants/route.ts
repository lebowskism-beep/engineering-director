import { randomUUID } from "node:crypto";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../src/security/read-bounded-request-text.js";
import { authenticateNeonUser } from "../../../src/auth/neon-managed-auth";
import {
  createTenantForUser,
  TenantProvisioningError,
} from "../../../src/db/tenant-provisioning";
import { withDatabaseTransactionContext, type DatabaseTransactionClient } from "../../../src/db/transaction";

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
     ORDER BY membership.created_at ASC, membership.tenant_id ASC`,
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

function sameOriginOrNativeBearer(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) {
    // Native clients do not have a browser origin. This API accepts bearer
    // tokens only (never cookie identity), and authenticateNeonUser verifies
    // the token before any database operation.
    return /^Bearer\s+[^\s]+$/i.test(request.headers.get("authorization")?.trim() ?? "");
  }
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

async function identityOrResponse(request: Request) {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) {
      return { response: privateJson({ error: "Sign in to continue." }, { status: 401 }) };
    }
    if (identity.oauthClientId !== undefined) return { response: privateJson({ error: "External OAuth clients cannot list or manage tenants." }, { status: 403 }) };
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

export async function GET(request: Request): Promise<Response> {
  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;
  try {
    const tenants = await withDatabaseTransactionContext(
      { kind: "subject", userSubject: auth.identity.userSubject },
      (client) => readTenantOptions(client, auth.identity.userSubject),
    );
    return privateJson({ tenants });
  } catch {
    return privateJson({ error: "Organizations could not be loaded." }, { status: 503 });
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;

  let body: unknown = null;
  let raw: string;
  try {
    raw = await readBoundedRequestText(request, 2048);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }
  if (raw.length > 0) {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
      return privateJson({ error: "A JSON request is required." }, { status: 415 });
    }
    try {
      body = JSON.parse(raw);
    } catch {
      return privateJson({ error: "The request body is invalid." }, { status: 400 });
    }
  }

  if (
    raw.length > 0 &&
    (typeof body !== "object" || body === null || Array.isArray(body) || !("name" in body))
  ) {
    return privateJson({ error: "The organization request is invalid." }, { status: 400 });
  }
  const organizationName =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).name
      : undefined;

  try {
    if (organizationName !== undefined) {
      if (typeof organizationName !== "string") {
        return privateJson({ error: "Organization name is invalid." }, { status: 400 });
      }
      const requestKey = request.headers.get("idempotency-key");
      if (
        !requestKey ||
        requestKey.length > 200 ||
        requestKey !== requestKey.trim()
      ) {
        return privateJson({ error: "A valid idempotency key is required." }, { status: 400 });
      }
      const created = await withDatabaseTransactionContext(
        { kind: "bootstrap", userSubject: auth.identity.userSubject },
        (client) => createTenantForUser(client, {
          userSubject: auth.identity.userSubject,
          requestKey,
          name: organizationName,
        }),
      );
      const tenants = await withDatabaseTransactionContext(
        { kind: "subject", userSubject: auth.identity.userSubject },
        (client) => readTenantOptions(client, auth.identity.userSubject),
      );
      if (!tenants.some((tenant) => tenant.tenantId === created.tenantId)) {
        throw new Error("Tenant provisioning did not produce an active membership.");
      }
      return privateJson(
        { tenants, createdTenantId: created.tenantId },
        { status: created.created ? 201 : 200 },
      );
    }

    const tenants = await withDatabaseTransactionContext(
      { kind: "bootstrap", userSubject: auth.identity.userSubject },
      async (client) => {
      const existing = await readTenantOptions(client, auth.identity.userSubject);
      if (existing.length > 0) return existing;

      const created = await createTenantForUser(client, {
        userSubject: auth.identity.userSubject,
        requestKey: FIRST_PERSONAL_TENANT_REQUEST_KEY,
        name: FIRST_PERSONAL_TENANT_NAME,
      });
      const tenants = await readTenantOptions(client, auth.identity.userSubject);
      if (!tenants.some((tenant) => tenant.tenantId === created.tenantId)) {
        throw new Error("Tenant provisioning did not produce an active membership.");
      }
      return tenants;
    });
    return privateJson({ tenants });
  } catch (error) {
    if (error instanceof TenantProvisioningError) {
      const status =
        error.code === "invalid_input" ? 400 :
        error.code === "idempotency_conflict" || error.code === "tenant_creation_incomplete" ? 409 :
        error.code === "not_authorized" ? 403 : 503;
      return privateJson({ error: error.message }, { status });
    }
    const incidentId = randomUUID();
    const errorName = error instanceof Error ? error.name : "UnknownError";
    const errorCode =
      typeof error === "object" && error !== null && "code" in error &&
      typeof (error as { code?: unknown }).code === "string"
        ? (error as { code: string }).code.slice(0, 32)
        : undefined;
    console.error("tenant_provisioning_failed", {
      incidentId,
      errorName,
      ...(errorCode ? { errorCode } : {}),
    });
    return privateJson(
      { error: "The organization could not be created. Reference: " + incidentId },
      { status: 503 },
    );
  }
}
