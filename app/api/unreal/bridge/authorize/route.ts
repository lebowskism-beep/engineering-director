import { authenticateNeonUser } from "../../../../../src/auth/neon-managed-auth";
import {
  findActiveTenantMembership,
  isValidTenantId,
} from "../../../../../src/db/tenant-memberships";
import { withDatabaseTransaction } from "../../../../../src/db/transaction";
import { authorizeUnrealBridgeRequest } from "../../../../../src/unreal/bridge-authorization";

const TENANT_HEADER = "x-engineering-director-tenant";
const MAX_BODY_BYTES = 20 * 1024;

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

async function readBoundedJson(request: Request): Promise<
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413 }
> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) return { ok: false, status: 400 };
    if (parsedLength > MAX_BODY_BYTES) return { ok: false, status: 413 };
  }
  if (!request.body) return { ok: false, status: 400 };

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let totalBytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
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

/**
 * Authenticates a paired local Unreal companion request and checks its exact
 * tenant/device/project grant. This endpoint authorizes only the read-only v2
 * capabilities and registered-project discovery commands; it does not execute
 * Editor, build, shell, or filesystem operations.
 */
export async function POST(request: Request): Promise<Response> {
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
  if (!identity) return response({ error: "Sign in to authorize the Unreal companion." }, 401);

  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) {
    return response({ error: "Select a valid tenant." }, 400);
  }

  const body = await readBoundedJson(request);
  if (!body.ok) {
    return response(
      { error: body.status === 413 ? "Request body is too large." : "Request body is invalid." },
      body.status,
    );
  }

  try {
    const result = await withDatabaseTransaction(async (client) => {
      const membership = await findActiveTenantMembership(client, tenantId, identity.userSubject);
      if (!membership) return { ok: false as const, reason: "tenant_membership_denied" as const };
      return authorizeUnrealBridgeRequest(client, tenantId, identity.userSubject, body.value);
    });

    if (!result.ok) {
      switch (result.reason) {
        case "invalid_tenant":
        case "invalid_actor":
        case "invalid_envelope":
          return response({ error: "The bridge request is invalid." }, 400);
        case "device_not_authorized":
        case "grant_denied":
        case "tenant_membership_denied":
          return response({ error: "The device or project grant is not authorized." }, 403);
        case "invalid_signature":
          return response({ error: "The bridge request could not be authenticated." }, 401);
        case "replayed_request":
          return response({ error: "The bridge request has already been used." }, 409);
        case "storage_unavailable":
          return response({ error: "Bridge authorization is temporarily unavailable." }, 503);
      }
    }

    return response({
      authorized: true,
      requestId: result.request.requestId,
      command: result.request.command,
    });
  } catch {
    return response({ error: "Bridge authorization is temporarily unavailable." }, 503);
  }
}
