import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { findActiveTenantMembership, isValidTenantId } from "../../../../../../src/db/tenant-memberships";
import { withDatabaseTransaction } from "../../../../../../src/db/transaction";
import { createUnrealBridgePairingSession } from "../../../../../../src/db/unreal-bridge-pairing";
import {
  createUnrealBridgePairingMaterial,
  isValidUnrealBridgeDeviceName,
} from "../../../../../../src/unreal/bridge-pairing";

const TENANT_HEADER = "x-engineering-director-tenant";
const MAX_BODY_BYTES = 4 * 1024;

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

/**
 * Starts a five-minute, one-use pairing ceremony for a local Unreal companion.
 * The raw high-entropy secret is returned once and is never written to storage.
 * Only tenant owners and admins can initiate device enrollment.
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
  if (!identity) return response({ error: "Sign in to pair an Unreal companion." }, 401);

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
    !("deviceName" in body.value)
  ) {
    return response({ error: "A valid companion device name is required." }, 400);
  }
  const deviceName = body.value.deviceName;
  if (!isValidUnrealBridgeDeviceName(deviceName)) {
    return response({ error: "A valid companion device name is required." }, 400);
  }

  try {
    const material = createUnrealBridgePairingMaterial();
    const result = await withDatabaseTransaction(async (client) => {
      const membership = await findActiveTenantMembership(client, tenantId, identity.userSubject);
      if (!membership || (membership.role !== "owner" && membership.role !== "admin")) return "forbidden" as const;
      const created = await createUnrealBridgePairingSession(client, {
        sessionId: material.sessionId,
        tenantId,
        userSubject: identity.userSubject,
        secretHash: material.secretHash,
        challenge: material.challenge,
        deviceName,
        expiresAt: material.expiresAt,
      });
      return created ? "created" as const : "limit" as const;
    });
    if (result === "forbidden") {
      return response({ error: "Only tenant owners and admins can pair devices." }, 403);
    }
    if (result === "limit") {
      return response({ error: "You already have five active pairing sessions. Wait for one to expire or complete before starting another." }, 429);
    }

    return response({
      sessionId: material.sessionId,
      tenantId,
      pairingSecret: material.pairingSecret,
      challenge: material.challenge,
      deviceName,
      expiresAt: material.expiresAt,
      expiresInSeconds: 300,
    }, 201);
  } catch {
    return response({ error: "Pairing could not be started. Try again shortly." }, 503);
  }
}
