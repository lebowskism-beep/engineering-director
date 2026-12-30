import { createPublicKey, randomBytes } from "node:crypto";
import { withAuthenticatedWorkspaceTransaction } from "../../../../../../../../src/db/workspace-transaction.js";
import { axiomRuntimePublicKeyFingerprint } from "../../../../../../../../src/axiom/runtime-pairing.js";
import {
  authenticateAxiomOperator,
  operatorDatabaseError,
  operatorPrivateJson,
  operatorSameOriginOrNativeBearer,
  operatorTenantError,
} from "../../../../../../../../src/axiom/operator-http.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;

function parseBody(value: unknown): { keyId: string; publicKeyPem: string } | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "keyId" && key !== "publicKeyPem")) return null;
  if (typeof record.keyId !== "string" || !KEY_ID.test(record.keyId) ||
      typeof record.publicKeyPem !== "string" ||
      record.publicKeyPem.length < 100 || record.publicKeyPem.length > 512) return null;
  return { keyId: record.keyId, publicKeyPem: record.publicKeyPem };
}

/** Creates a new pending Ed25519 key challenge while preserving the old active key for overlap. */
export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; runtimeId: string }> },
): Promise<Response> {
  if (!operatorSameOriginOrNativeBearer(request)) {
    return operatorPrivateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const { workspaceId, runtimeId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(runtimeId)) {
    return operatorPrivateJson({ error: "Valid workspace and runtime identifiers are required." }, { status: 400 });
  }
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return operatorPrivateJson({ error: "A JSON request is required." }, { status: 415 });
  }
  let bodyText: string;
  try {
    bodyText = await readBoundedRequestText(request, 2_048);
  } catch (error) {
    return operatorPrivateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return operatorPrivateJson({ error: "The Axiom key rotation request is invalid." }, { status: 400 });
  }
  const input = parseBody(parsed);
  if (!input) return operatorPrivateJson({ error: "The Axiom key rotation request does not match the supported schema." }, { status: 400 });

  const auth = await authenticateAxiomOperator(request);
  if ("response" in auth) return auth.response;

  let canonicalPublicKey: string;
  let fingerprintSha256: string;
  try {
    const publicKey = createPublicKey(input.publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519") {
      return operatorPrivateJson({ error: "A valid Ed25519 public key is required." }, { status: 400 });
    }
    canonicalPublicKey = publicKey.export({ type: "spki", format: "pem" }).toString();
    fingerprintSha256 = axiomRuntimePublicKeyFingerprint(canonicalPublicKey);
  } catch {
    return operatorPrivateJson({ error: "A valid Ed25519 public key is required." }, { status: 400 });
  }

  try {
    const result = await withAuthenticatedWorkspaceTransaction(
      {
        userSubject: auth.identity.userSubject,
        tenantId: request.headers.get(TENANT_HEADER),
        workspaceId,
      },
      async (client, access) => {
        if (access.role !== "owner" && access.role !== "admin") return { kind: "forbidden" as const };
        const challengeBytes = randomBytes(32);
        const created = await client.query(
          `SELECT challenge_id::text AS "challengeId",
                  runtime_id::text AS "runtimeId",
                  tenant_id::text AS "tenantId",
                  workspace_id::text AS "workspaceId",
                  approved_by_subject AS "approvedBySubject",
                  key_id AS "keyId",
                  challenge_bytes AS "challengeBytes",
                  expires_at::text AS "expiresAt",
                  public_key_pem AS "publicKeyPem",
                  fingerprint_sha256 AS "fingerprintSha256",
                  replayed
           FROM axiom_private.operator_create_key_rotation_challenge(
             $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::bytea
           )`,
          [access.tenantId, access.workspaceId, runtimeId, input.keyId, canonicalPublicKey, fingerprintSha256, challengeBytes],
        );
        const row = created.rows[0] as Record<string, unknown> | undefined;
        const challengeExpiresAt = row && typeof row.expiresAt === "string" ? new Date(row.expiresAt) : null;
        if (!row || row.runtimeId !== runtimeId || row.tenantId !== access.tenantId ||
            row.workspaceId !== access.workspaceId || typeof row.challengeId !== "string" ||
            typeof row.approvedBySubject !== "string" || row.keyId !== input.keyId ||
            !(row.challengeBytes instanceof Uint8Array) || typeof row.expiresAt !== "string" ||
            !challengeExpiresAt || !Number.isFinite(challengeExpiresAt.getTime()) ||
            row.publicKeyPem !== canonicalPublicKey || row.fingerprintSha256 !== fingerprintSha256 ||
            typeof row.replayed !== "boolean") {
          throw new Error("Axiom key rotation challenge returned an invalid result.");
        }
        return {
          kind: "created" as const,
          challengeId: row.challengeId,
          runtimeId,
          tenantId: access.tenantId,
          workspaceId: access.workspaceId,
          approvedBySubject: row.approvedBySubject,
          keyId: row.keyId,
          challenge: Buffer.from(row.challengeBytes).toString("base64url"),
          expiresAt: challengeExpiresAt.toISOString(),
          fingerprintSha256: row.fingerprintSha256,
          replayed: row.replayed,
        };
      },
    );
    if (result.kind === "forbidden") {
      return operatorPrivateJson({ error: "Only the original pairing owner/admin can rotate this runtime key." }, { status: 403 });
    }
    return operatorPrivateJson({ rotationChallenge: result }, { status: result.replayed ? 200 : 201 });
  } catch (error) {
    const mapped = operatorTenantError(error);
    if (mapped) return mapped;
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code === "23505") return operatorPrivateJson({ error: "This key ID or public-key fingerprint has already been used for this runtime." }, { status: 409 });
    return operatorDatabaseError(error, "The Axiom key rotation challenge could not be created.");
  }
}
