import { randomUUID } from "node:crypto";
import { findActiveTenantMembership } from "../../../../../../src/db/tenant-memberships";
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

const MAX_BODY_BYTES = 12 * 1024;

type CompletionResult =
  | { readonly ok: true; readonly deviceId: string; readonly tenantId: string }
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
 * Completes a one-time pairing ceremony for a native companion. The user-facing
 * start endpoint requires an authenticated tenant owner/admin; this claim uses
 * the one-time 256-bit secret and Ed25519 proof. The initiating user's active
 * owner/admin membership is revalidated from the locked session before enrollment.
 * Invalid proofs consume one attempt; success consumes the session and registers
 * the device atomically. No user access token is sent to the companion.
 */
export async function POST(request: Request): Promise<Response> {
  if (!sameOriginWhenPresent(request)) return response({ error: "Request rejected." }, 403);

  // Native companions authenticate this claim with the one-time high-entropy
  // pairing secret and Ed25519 proof. The initiating user's authority is
  // revalidated from the locked server-side session below.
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
      const session = await lockPendingUnrealBridgePairingSession(client, sessionId);
      if (!session) return { ok: false, reason: "invalid_or_expired" };

      const membership = await findActiveTenantMembership(client, session.tenantId, session.userSubject);
      if (!membership || (membership.role !== "owner" && membership.role !== "admin")) {
        return { ok: false, reason: "forbidden" };
      }

      const validSecret = matchesUnrealBridgePairingSecret(pairingSecret, session.secretHash);
      const validProof = publicKeyPem !== null &&
        verifyUnrealBridgePairingProof(session.sessionId, session.challenge, proofSignature, publicKeyPem);

      if (!validSecret || !validProof) {
        await recordUnrealBridgePairingFailure(client, session.sessionId);
        return { ok: false, reason: "invalid_or_expired" };
      }

      const registeredDevice = await completeUnrealBridgePairingSession(client, {
        sessionId: session.sessionId,
        deviceId,
        publicKeyPem,
      });
      if (!registeredDevice) return { ok: false, reason: "invalid_or_expired" };
      return { ok: true, ...registeredDevice };
    });

    if (result.ok) return response({
      paired: true,
      deviceId: result.deviceId,
      tenantId: result.tenantId,
    }, 201);
    if (result.reason === "forbidden") {
      return response({ error: "Only tenant owners and admins can pair devices." }, 403);
    }
    return response({ error: "The pairing code is invalid, expired, or already used." }, 409);
  } catch {
    return response({ error: "Pairing could not be completed. Try again shortly." }, 503);
  }
}
