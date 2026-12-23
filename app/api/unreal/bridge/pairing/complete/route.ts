import { randomUUID } from "node:crypto";
import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { findActiveTenantMembership, isValidTenantId } from "../../../../../../src/db/tenant-memberships";
import {
  completeUnrealBridgePairingSession,
  lockPendingUnrealBridgePairingSession,
  recordUnrealBridgePairingFailure,
} from "../../../../../../src/db/unreal-bridge-pairing";
import { withDatabaseTransaction } from "../../../../../../src/db/transaction";
import {
  matchesUnrealBridgePairingSecret,
  normalizeUnrealBridgePublicKeyPem,
  verifyUnrealBridgePairingProof,
} from "../../../../../../src/unreal/bridge-pairing";

const TENANT_HEADER = "x-engineering-director-tenant";
const MAX_BODY_BYTES = 12 * 1024;

type CompletionResult =
  | { readonly ok: true; readonly deviceId: string }
  | { readonly ok: false; readonly reason: "forbidden" | "invalid_or_expired" | "storage_unavailable" };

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
 * Completes a one-time pairing ceremony. A session row is locked while the
 * secret and Ed25519 proof are checked. Invalid proofs consume one attempt;
 * successful enrollment consumes the session and inserts the device atomically.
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
  if (!identity) return response({ error: "Sign in to complete companion pairing." }, 401);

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
    Object.keys(body.value).length !== 4 ||
    !("sessionId" in body.value) ||
    !("pairingSecret" in body.value) ||
    !("publicKeyPem" in body.value) ||
    !("proofSignature" in body.value) ||
    typeof body.value.sessionId !== "string" ||
    body.value.sessionId.length > 64 ||
    typeof body.value.pairingSecret !== "string" ||
    body.value.pairingSecret.length > 64 ||
    typeof body.value.publicKeyPem !== "string" ||
    body.value.publicKeyPem.length > 4096 ||
    typeof body.value.proofSignature !== "string" ||
    body.value.proofSignature.length > 128
  ) {
    return response({ error: "Pairing completion data is invalid." }, 400);
  }

  const { sessionId, pairingSecret, publicKeyPem: submittedPublicKey, proofSignature } = body.value;
  const publicKeyPem = normalizeUnrealBridgePublicKeyPem(submittedPublicKey);
  const deviceId = randomUUID();

  try {
    const result = await withDatabaseTransaction<CompletionResult>(async (client) => {
      const membership = await findActiveTenantMembership(client, tenantId, identity.userSubject);
      if (!membership || (membership.role !== "owner" && membership.role !== "admin")) {
        return { ok: false, reason: "forbidden" };
      }

      const session = await lockPendingUnrealBridgePairingSession(client, sessionId);
      if (
        !session ||
        session.tenantId !== tenantId ||
        session.userSubject !== identity.userSubject
      ) {
        return { ok: false, reason: "invalid_or_expired" };
      }

      const validSecret = matchesUnrealBridgePairingSecret(pairingSecret, session.secretHash);
      const validProof = publicKeyPem !== null &&
        verifyUnrealBridgePairingProof(session.sessionId, session.challenge, proofSignature, publicKeyPem);

      if (!validSecret || !validProof) {
        await recordUnrealBridgePairingFailure(client, session.sessionId);
        return { ok: false, reason: "invalid_or_expired" };
      }

      const registeredDeviceId = await completeUnrealBridgePairingSession(client, {
        sessionId: session.sessionId,
        deviceId,
        publicKeyPem,
      });
      if (!registeredDeviceId) return { ok: false, reason: "invalid_or_expired" };
      return { ok: true, deviceId: registeredDeviceId };
    });

    if (result.ok) return response({ paired: true, deviceId: result.deviceId }, 201);
    if (result.reason === "forbidden") {
      return response({ error: "Only tenant owners and admins can pair devices." }, 403);
    }
    return response({ error: "The pairing code is invalid, expired, or already used." }, 409);
  } catch {
    return response({ error: "Pairing could not be completed. Try again shortly." }, 503);
  }
}
