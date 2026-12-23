import { createHash } from "node:crypto";
import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import {
  findActiveTenantMembership,
  isValidTenantId,
} from "../../../../../../src/db/tenant-memberships";
import { withDatabaseTransaction } from "../../../../../../src/db/transaction";
import { insertUnrealBridgePairingChallenge } from "../../../../../../src/db/unreal-bridge-pairing";
import { createUnrealBridgePairingChallenge } from "../../../../../../src/unreal/bridge-pairing";

const TENANT_HEADER = "x-engineering-director-tenant";

function response(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/** Create a five-minute, single-use challenge after an authenticated user action. */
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

  const challenge = createUnrealBridgePairingChallenge();
  try {
    const inserted = await withDatabaseTransaction(async (client) => {
      const membership = await findActiveTenantMembership(client, tenantId, identity.userSubject);
      if (!membership) return false;
      await insertUnrealBridgePairingChallenge(client, {
        id: challenge.pairingId,
        tenantId,
        userSubject: identity.userSubject,
        challengeHash: createHash("sha256").update(challenge.challenge).digest("hex"),
        expiresAt: challenge.expiresAt,
      });
      return true;
    });
    if (!inserted) return response({ error: "The selected tenant is not available to this account." }, 403);
    return response(challenge, 201);
  } catch {
    return response({ error: "Pairing could not be started. Try again." }, 503);
  }
}
