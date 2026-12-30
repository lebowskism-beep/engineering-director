import { createPublicKey, randomBytes, randomUUID } from "node:crypto";
import { authenticateNeonUser } from "../../../../../../src/auth/neon-managed-auth";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../../../src/security/read-bounded-request-text.js";
import { withAuthenticatedTenantTransaction } from "../../../../../../src/db/tenant-transaction";
import { setDatabaseTransactionIdentityContext } from "../../../../../../src/db/transaction";
import { TenantSelectionError } from "../../../../../../src/web/tenant-context";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function reply(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}
function sameOrigin(request: Request): boolean {
  if (/^Bearer\s+[^\s]+$/i.test(request.headers.get("authorization")?.trim() ?? "")) return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }): Promise<Response> {
  if (!sameOrigin(request)) return reply({ error: "This request was not accepted." }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return reply({ error: "A JSON request is required." }, 415);
  let identity: { userSubject: string };
  try {
    const found = await authenticateNeonUser(request);
    if (!found) return reply({ error: "Sign in to continue." }, 401);
    if (found.oauthClientId !== undefined) return reply({ error: "External OAuth clients cannot issue or complete worker pairing." }, 403);
    identity = found;
  } catch { return reply({ error: "Sign-in verification is temporarily unavailable." }, 503); }

  const { workspaceId } = await context.params;
  if (!UUID.test(workspaceId)) return reply({ error: "A valid workspace identifier is required." }, 400);
  let body: unknown;
  try { body = JSON.parse(await readBoundedRequestText(request, 8192)); }
  catch (error) { return reply({ error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." }, error instanceof RequestBodyTooLargeError ? 413 : 400); }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return reply({ error: "Pairing details are required." }, 400);
  const input = body as Record<string, unknown>;
  if (Object.keys(input).length !== 2 || typeof input.label !== "string" || input.label.trim() !== input.label || input.label.length < 1 || input.label.length > 80 || /[\u0000-\u001f\u007f]/.test(input.label) || typeof input.publicKeyPem !== "string" || input.publicKeyPem.length < 100 || input.publicKeyPem.length > 512) {
    return reply({ error: "A valid worker label and Ed25519 public key are required." }, 400);
  }
  let publicKeyPem: string;
  try {
    const key = createPublicKey(input.publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") return reply({ error: "The worker public key must use Ed25519." }, 400);
    publicKeyPem = key.export({ type: "spki", format: "pem" }).toString();
  } catch { return reply({ error: "The worker public key is invalid." }, 400); }

  const challengeId = randomUUID();
  const keyId = randomUUID().replaceAll("-", "");
  const challenge = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + 5 * 60 * 1000;
  try {
    const result = await withAuthenticatedTenantTransaction(
      { userSubject: identity.userSubject, tenantId: request.headers.get(TENANT_HEADER) },
      async (client, membership) => {
        if (membership.role !== "owner" && membership.role !== "admin") return { kind: "forbidden" as const };
        await setDatabaseTransactionIdentityContext(client, { kind: "tenant", userSubject: identity.userSubject, tenantId: membership.tenantId, workspaceId });
        const workspace = await client.query("SELECT id FROM app.workspaces WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'active' FOR UPDATE", [membership.tenantId, workspaceId]);
        if (workspace.rowCount !== 1) return { kind: "not-found" as const };
        const pending = await client.query(
          `SELECT count(*)::integer AS "pendingCount"
           FROM app.local_worker_pairing_challenges
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND actor_subject = $3 AND consumed_at IS NULL AND expires_at > now()`,
          [membership.tenantId, workspaceId, identity.userSubject],
        );
        const pendingCount = Number((pending.rows[0] as { pendingCount?: unknown } | undefined)?.pendingCount);
        if (!Number.isSafeInteger(pendingCount) || pendingCount < 0) throw new Error("Pairing challenge count is invalid.");
        if (pendingCount >= 5) return { kind: "rate-limited" as const };
        await client.query(
          `INSERT INTO app.local_worker_pairing_challenges (
             id, tenant_id, workspace_id, actor_subject, label, key_id, public_key_pem, challenge, expires_at
           ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, to_timestamp($9::double precision / 1000))`,
          [challengeId, membership.tenantId, workspaceId, identity.userSubject, input.label, keyId, publicKeyPem, challenge, expiresAt],
        );
        await client.query(
          `INSERT INTO app.audit_events (tenant_id, actor_subject, workspace_id, event_type, details)
           VALUES ($1::uuid, $2, $3::uuid, 'worker.pairing_challenge_issued',
             jsonb_build_object('challengeId', $4::text, 'keyId', $5::text, 'label', $6::text, 'expiresAt', $7::bigint))`,
          [membership.tenantId, identity.userSubject, workspaceId, challengeId, keyId, input.label, expiresAt],
        );
        return { kind: "created" as const, tenantId: membership.tenantId };
      },
    );
    if (result.kind === "forbidden") return reply({ error: "Only workspace owners and admins can pair workers." }, 403);
    if (result.kind === "not-found") return reply({ error: "Active workspace not found." }, 404);
    if (result.kind === "rate-limited") return reply({ error: "Too many unexpired pairing challenges exist for this workspace. Complete or let one expire before requesting another." }, 429);
    return reply({ challenge: { challengeId, tenantId: result.tenantId, workspaceId, actorSubject: identity.userSubject, keyId, challenge, expiresAt } }, 201);
  } catch (error) {
    if (error instanceof TenantSelectionError) return reply({ error: error.message, code: error.code }, error.code === "tenant_selection_required" ? 409 : 403);
    return reply({ error: "The worker pairing challenge could not be created." }, 503);
  }
}
