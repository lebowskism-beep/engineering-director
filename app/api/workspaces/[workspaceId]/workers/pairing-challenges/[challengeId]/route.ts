import { createPublicKey, randomUUID } from "node:crypto";
import { authenticateNeonUser } from "../../../../../../../src/auth/neon-managed-auth";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../../../../src/security/read-bounded-request-text.js";
import { withAuthenticatedTenantTransaction } from "../../../../../../../src/db/tenant-transaction";
import { setDatabaseTransactionIdentityContext } from "../../../../../../../src/db/transaction";
import { verifyLocalWorkerPairingProof, type LocalWorkerPairingChallenge } from "../../../../../../../src/sandbox/local-worker-pairing.js";
import { TenantSelectionError } from "../../../../../../../src/web/tenant-context";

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

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string; challengeId: string }> }): Promise<Response> {
  if (!sameOrigin(request)) return reply({ error: "This request was not accepted." }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return reply({ error: "A JSON request is required." }, 415);
  let identity: { userSubject: string };
  try {
    const found = await authenticateNeonUser(request);
    if (!found) return reply({ error: "Sign in to continue." }, 401);
    if (found.oauthClientId !== undefined) return reply({ error: "External OAuth clients cannot issue or complete worker pairing." }, 403);
    identity = found;
  } catch { return reply({ error: "Sign-in verification is temporarily unavailable." }, 503); }

  const { workspaceId, challengeId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(challengeId)) return reply({ error: "Valid workspace and challenge identifiers are required." }, 400);
  let body: unknown;
  try { body = JSON.parse(await readBoundedRequestText(request, 2048)); }
  catch (error) { return reply({ error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." }, error instanceof RequestBodyTooLargeError ? 413 : 400); }
  if (typeof body !== "object" || body === null || Array.isArray(body) || typeof (body as Record<string, unknown>).signature !== "string") return reply({ error: "A worker proof signature is required." }, 400);
  const signature = (body as { signature: string }).signature;
  if (signature.length !== 86) return reply({ error: "The worker proof signature is invalid." }, 400);

  const workerId = randomUUID();
  try {
    const result = await withAuthenticatedTenantTransaction(
      { userSubject: identity.userSubject, tenantId: request.headers.get(TENANT_HEADER) },
      async (client, membership) => {
        if (membership.role !== "owner" && membership.role !== "admin") return { kind: "forbidden" as const };
        await setDatabaseTransactionIdentityContext(client, { kind: "tenant", userSubject: identity.userSubject, tenantId: membership.tenantId, workspaceId });
        const selected = await client.query(
          `SELECT id::text AS "challengeId", tenant_id::text AS "tenantId", workspace_id::text AS "workspaceId",
                  actor_subject AS "actorSubject", label, key_id AS "keyId", public_key_pem AS "publicKeyPem",
                  challenge, floor(extract(epoch FROM expires_at) * 1000)::bigint AS "expiresAt",
                  consumed_at AS "consumedAt"
           FROM app.local_worker_pairing_challenges
           WHERE id = $1::uuid AND tenant_id = $2::uuid AND workspace_id = $3::uuid
           FOR UPDATE`,
          [challengeId, membership.tenantId, workspaceId],
        );
        const row = selected.rows[0] as Record<string, unknown> | undefined;
        if (!row || row.actorSubject !== identity.userSubject || row.consumedAt !== null) return { kind: "not-found" as const };
        const challenge: LocalWorkerPairingChallenge = {
          challengeId: String(row.challengeId), tenantId: String(row.tenantId), workspaceId: String(row.workspaceId),
          actorSubject: String(row.actorSubject), keyId: String(row.keyId), challenge: String(row.challenge),
          expiresAt: Number(row.expiresAt),
        };
        let verified = false;
        try { verified = verifyLocalWorkerPairingProof(challenge, signature, createPublicKey(String(row.publicKeyPem))); }
        catch { verified = false; }
        if (!verified) return { kind: "invalid-proof" as const };
        const consumed = await client.query(
          `UPDATE app.local_worker_pairing_challenges SET consumed_at = now()
           WHERE id = $1::uuid AND consumed_at IS NULL AND expires_at > now()`,
          [challengeId],
        );
        if (consumed.rowCount !== 1) return { kind: "expired" as const };
        await client.query(
          `INSERT INTO app.local_workers (id, tenant_id, workspace_id, paired_by_subject, label, key_id, public_key_pem, capabilities)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, ARRAY['node_builtin_tests']::text[])`,
          [workerId, membership.tenantId, workspaceId, identity.userSubject, row.label, row.keyId, row.publicKeyPem],
        );
        await client.query(
          `INSERT INTO app.audit_events (tenant_id, actor_subject, workspace_id, event_type, details)
           VALUES ($1::uuid, $2, $3::uuid, 'worker.registered',
             jsonb_build_object('workerId', $4::text, 'challengeId', $5::text, 'keyId', $6::text, 'capability', 'node_builtin_tests'))`,
          [membership.tenantId, identity.userSubject, workspaceId, workerId, challengeId, row.keyId],
        );
        return { kind: "paired" as const, label: String(row.label), keyId: String(row.keyId) };
      },
    );
    if (result.kind === "forbidden") return reply({ error: "Only workspace owners and admins can pair workers." }, 403);
    if (result.kind === "not-found") return reply({ error: "The pairing challenge is unavailable or already consumed." }, 404);
    if (result.kind === "invalid-proof") return reply({ error: "The worker did not prove possession of the registered private key." }, 401);
    if (result.kind === "expired") return reply({ error: "The pairing challenge has expired." }, 410);
    return reply({ worker: { workerId, label: result.label, keyId: result.keyId, capabilities: ["node_builtin_tests"], status: "active" } }, 201);
  } catch (error) {
    if (error instanceof TenantSelectionError) return reply({ error: error.message, code: error.code }, error.code === "tenant_selection_required" ? 409 : 403);
    return reply({ error: "The worker could not be paired." }, 503);
  }
}
