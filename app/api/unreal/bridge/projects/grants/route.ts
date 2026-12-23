import { randomUUID } from "node:crypto";
import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { findActiveTenantMembership, isValidTenantId } from "../../../../../../src/db/tenant-memberships";
import { withDatabaseTransaction } from "../../../../../../src/db/transaction";
import {
  grantUnrealBridgeProjectDiscovery,
  revokeUnrealBridgeProjectDiscovery,
} from "../../../../../../src/db/unreal-bridge";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 1024;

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

async function readBody(request: Request): Promise<
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413 }
> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const length = Number(contentLength);
    if (!Number.isSafeInteger(length) || length < 0) return { ok: false, status: 400 };
    if (length > MAX_BODY_BYTES) return { ok: false, status: 413 };
  }
  if (!request.body) return { ok: false, status: 400 };
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 413 };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400 };
  } finally {
    reader.releaseLock();
  }
}

type ManagerAuth =
  | { readonly ok: true; readonly identity: { userSubject: string }; readonly tenantId: string }
  | { readonly ok: false; readonly response: Response };

async function authenticateManager(request: Request): Promise<ManagerAuth> {
  if (!sameOriginWhenPresent(request)) {
    return { ok: false, response: response({ error: "Request rejected." }, 403) };
  }

  let identity: { userSubject: string } | null;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const unauthorized = message.includes("invalid or expired");
    return {
      ok: false,
      response: response(
        { error: unauthorized ? "Sign-in has expired." : "Sign-in verification is unavailable." },
        unauthorized ? 401 : 503,
      ),
    };
  }
  if (!identity) {
    return { ok: false, response: response({ error: "Sign in to manage project capabilities." }, 401) };
  }

  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) {
    return { ok: false, response: response({ error: "Select a valid tenant." }, 400) };
  }
  return { ok: true, identity, tenantId };
}

function validObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

/** Grant the only currently supported capability: read-only project discovery. */
export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateManager(request);
  if (!auth.ok) return auth.response;

  const body = await readBody(request);
  if (!body.ok) {
    return response({ error: body.status === 413 ? "Request body is too large." : "Request body is invalid." }, body.status);
  }
  const value = body.value;
  if (!validObject(value, ["projectId"]) ||
      typeof value.projectId !== "string" || !UUID_PATTERN.test(value.projectId)) {
    return response({ error: "A valid project ID is required." }, 400);
  }
  const projectId = value.projectId;

  try {
    const result = await withDatabaseTransaction(async (client) => {
      const membership = await findActiveTenantMembership(client, auth.tenantId, auth.identity.userSubject);
      if (!membership || (membership.role !== "owner" && membership.role !== "admin")) {
        return { authorized: false as const, grantId: null };
      }
      const grantId = await grantUnrealBridgeProjectDiscovery(client, {
        tenantId: auth.tenantId,
        projectId,
        grantId: randomUUID(),
        grantedBySubject: auth.identity.userSubject,
      });
      return { authorized: true as const, grantId };
    });
    if (!result.authorized) return response({ error: "Only tenant owners and admins can grant project capabilities." }, 403);
    if (!result.grantId) return response({ error: "The active project was not found for this tenant." }, 404);
    return response({ granted: true, capability: "project:discover", grantId: result.grantId });
  } catch {
    return response({ error: "The project capability could not be granted." }, 503);
  }
}

/** Revoke one discovery grant without changing the device or project registration. */
export async function DELETE(request: Request): Promise<Response> {
  const auth = await authenticateManager(request);
  if (!auth.ok) return auth.response;

  const body = await readBody(request);
  if (!body.ok) {
    return response({ error: body.status === 413 ? "Request body is too large." : "Request body is invalid." }, body.status);
  }
  const value = body.value;
  if (!validObject(value, ["projectId", "grantId"]) ||
      typeof value.projectId !== "string" || !UUID_PATTERN.test(value.projectId) ||
      typeof value.grantId !== "string" || !UUID_PATTERN.test(value.grantId)) {
    return response({ error: "Valid project and grant IDs are required." }, 400);
  }
  const projectId = value.projectId;
  const grantId = value.grantId;

  try {
    const result = await withDatabaseTransaction(async (client) => {
      const membership = await findActiveTenantMembership(client, auth.tenantId, auth.identity.userSubject);
      if (!membership || (membership.role !== "owner" && membership.role !== "admin")) {
        return { authorized: false as const, revoked: false };
      }
      const revoked = await revokeUnrealBridgeProjectDiscovery(
        client,
        auth.tenantId,
        projectId,
        grantId,
        auth.identity.userSubject,
      );
      return { authorized: true as const, revoked };
    });
    if (!result.authorized) return response({ error: "Only tenant owners and admins can revoke project capabilities." }, 403);
    if (!result.revoked) return response({ error: "The active discovery grant was not found." }, 404);
    return response({ revoked: true, capability: "project:discover", grantId });
  } catch {
    return response({ error: "The project capability could not be revoked." }, 503);
  }
}
