import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { findActiveTenantMembership, isValidTenantId } from "../../../../../../src/db/tenant-memberships";
import { withDatabaseTransaction } from "../../../../../../src/db/transaction";
import { revokeUnrealBridgeDevice } from "../../../../../../src/db/unreal-bridge";

const TENANT_HEADER = "x-engineering-director-tenant";
const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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

async function readBody(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; status: 400 | 413 }> {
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

/** Revoke a paired device and every project capability attached to it. */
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
  if (!identity) return response({ error: "Sign in to manage Unreal companion devices." }, 401);

  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) return response({ error: "Select a valid tenant." }, 400);

  const body = await readBody(request);
  if (!body.ok) {
    return response({ error: body.status === 413 ? "Request body is too large." : "Request body is invalid." }, body.status);
  }
  if (
    typeof body.value !== "object" ||
    body.value === null ||
    Array.isArray(body.value) ||
    Object.keys(body.value).length !== 1 ||
    !("deviceId" in body.value) ||
    typeof body.value.deviceId !== "string" ||
    !DEVICE_ID_PATTERN.test(body.value.deviceId)
  ) {
    return response({ error: "A valid device ID is required." }, 400);
  }
  const deviceId = body.value.deviceId;

  try {
    const result = await withDatabaseTransaction(async (client) => {
      const membership = await findActiveTenantMembership(client, tenantId, identity.userSubject);
      if (!membership || (membership.role !== "owner" && membership.role !== "admin")) {
        return { authorized: false as const, revoked: false };
      }
      const revoked = await revokeUnrealBridgeDevice(client, tenantId, deviceId);
      return { authorized: true as const, revoked };
    });
    if (!result.authorized) return response({ error: "Only tenant owners and admins can revoke devices." }, 403);
    if (!result.revoked) return response({ error: "The active device was not found." }, 404);
    return response({ revoked: true, deviceId });
  } catch {
    return response({ error: "Device revocation is temporarily unavailable." }, 503);
  }
}
