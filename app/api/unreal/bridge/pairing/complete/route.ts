import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import {
  findActiveTenantMembership,
  isValidTenantId,
} from "../../../../../../src/db/tenant-memberships";
import { withDatabaseTransaction } from "../../../../../../src/db/transaction";
import { completeUnrealBridgePairing } from "../../../../../../src/db/unreal-bridge-pairing";
import { verifyUnrealBridgePairingProof } from "../../../../../../src/unreal/bridge-pairing";

const TENANT_HEADER = "x-engineering-director-tenant";
const MAX_BODY_BYTES = 12 * 1024;

function response(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function readBoundedJson(request: Request): Promise<
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413 }
> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (!Number.isSafeInteger(parsed) || parsed < 0) return { ok: false, status: 400 };
    if (parsed > MAX_BODY_BYTES) return { ok: false, status: 413 };
  }
  if (!request.body) return { ok: false, status: 400 };

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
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

/** Complete user-initiated pairing only after proof of possession of the device key. */
export async function POST(request: Request): Promise<Response> {
  let identity: { userSubject: string } | null;
  try {
    identity = await authenticateNeonUser(request);
  } catch {
    return response({ error: "Sign-in verification is unavailable." }, 503);
  }
  if (!identity) return response({ error: "Sign in to pair a local Unreal companion." }, 401);

  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) {
    return response({ error: "Select a valid tenant." }, 400);
  }

  const body = await readBoundedJson(request);
  if (!body.ok) {
    return response(
      { error: body.status === 413 ? "Pairing proof is too large." : "Pairing proof is invalid." },
      body.status,
    );
  }

  const proof = verifyUnrealBridgePairingProof(body.value, tenantId, identity.userSubject);
  if (!proof.ok) return response({ error: "The companion could not prove possession of its device key." }, 401);

  try {
    const result = await withDatabaseTransaction(async (client) => {
      const membership = await findActiveTenantMembership(client, tenantId, identity.userSubject);
      if (!membership) return "membership_denied" as const;
      const paired = await completeUnrealBridgePairing(client, {
        pairingId: proof.pairingId,
        tenantId,
        userSubject: identity.userSubject,
        challengeHash: proof.challengeHash,
        deviceId: proof.deviceId,
        publicKeyPem: proof.publicKeyPem,
      });
      return paired ? "paired" as const : "challenge_unavailable" as const;
    });

    if (result === "membership_denied") {
      return response({ error: "The selected tenant is not available to this account." }, 403);
    }
    if (result === "challenge_unavailable") {
      return response({ error: "The pairing challenge is expired, consumed, or unavailable." }, 409);
    }
    return response({ paired: true, deviceId: proof.deviceId }, 201);
  } catch {
    return response({ error: "Pairing could not be completed. Try again." }, 503);
  }
}
