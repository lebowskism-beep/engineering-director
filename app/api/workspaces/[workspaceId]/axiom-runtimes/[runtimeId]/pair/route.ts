import { createPublicKey, type KeyObject } from "node:crypto";
import { authenticateNeonUser } from "../../../../../../../src/auth/neon-managed-auth.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../../../../src/db/workspace-transaction.js";
import { TenantSelectionError } from "../../../../../../../src/web/tenant-context.js";
import {
  axiomRuntimePublicKeyFingerprint,
  verifyAxiomRuntimePairingProof,
  type AxiomRuntimePairingChallenge,
} from "../../../../../../../src/axiom/runtime-pairing.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  return Response.json(body, { ...init, headers });
}

function sameOriginOrNativeBearer(request: Request): boolean {
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  if (/^Bearer\s+[^\s]+$/i.test(authorization)) return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function tenantError(error: unknown): Response | null {
  if (error instanceof TenantSelectionError) {
    const status = error.code === "tenant_selection_required" ? 409
      : error.code === "invalid_tenant" ? 400 : 403;
    return privateJson({ error: error.message, code: error.code }, { status });
  }
  if (error instanceof WorkspaceAccessError) {
    return privateJson({ error: "You do not have access to an active workspace in this organization." }, { status: 403 });
  }
  return null;
}

async function authenticate(request: Request) {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) return { response: privateJson({ error: "Sign in to continue." }, { status: 401 }) };
    if (identity.oauthClientId !== undefined) {
      return { response: privateJson({ error: "External OAuth clients cannot manage Axiom runtimes." }, { status: 403 }) };
    }
    return { identity };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return {
      response: privateJson(
        { error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." },
        { status },
      ),
    };
  }
}

function parseBody(value: unknown): { challengeId: string; signature: string } | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "challengeId" && key !== "signature")) return null;
  if (typeof record.challengeId !== "string" || !UUID.test(record.challengeId) ||
      typeof record.signature !== "string" || !SIGNATURE.test(record.signature)) return null;
  return { challengeId: record.challengeId, signature: record.signature };
}

/** Verifies host proof-of-possession and atomically consumes the exact pairing challenge. */
export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; runtimeId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const { workspaceId, runtimeId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(runtimeId)) {
    return privateJson({ error: "Valid workspace and runtime identifiers are required." }, { status: 400 });
  }
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }

  let bodyText: string;
  try {
    bodyText = await readBoundedRequestText(request, 2_048);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return privateJson({ error: "The Axiom pairing proof is invalid." }, { status: 400 });
  }
  const input = parseBody(parsed);
  if (!input) return privateJson({ error: "The Axiom pairing proof does not match the supported schema." }, { status: 400 });

  const auth = await authenticate(request);
  if ("response" in auth && auth.response !== undefined) return auth.response;

  try {
    const result = await withAuthenticatedWorkspaceTransaction(
      {
        userSubject: auth.identity.userSubject,
        tenantId: request.headers.get(TENANT_HEADER),
        workspaceId,
      },
      async (client, access) => {
        if (access.role !== "owner" && access.role !== "admin") {
          return { kind: "forbidden" as const };
        }

        const challengeResult = await client.query(
          `SELECT challenge_id::text AS "challengeId",
                  runtime_id::text AS "runtimeId",
                  tenant_id::text AS "tenantId",
                  workspace_id::text AS "workspaceId",
                  approved_by_subject AS "approvedBySubject",
                  key_id AS "keyId",
                  challenge_bytes AS "challengeBytes",
                  (extract(epoch FROM expires_at) * 1000)::bigint AS "expiresAt",
                  public_key_pem AS "publicKeyPem",
                  fingerprint_sha256 AS "fingerprintSha256"
           FROM axiom_private.operator_get_pairing_challenge($1::uuid, $2::uuid, $3::uuid)`,
          [access.tenantId, access.workspaceId, input.challengeId],
        );
        const row = challengeResult.rows[0] as Record<string, unknown> | undefined;
        if (!row || row.runtimeId !== runtimeId || row.tenantId !== access.tenantId ||
            row.workspaceId !== access.workspaceId || row.challengeId !== input.challengeId ||
            typeof row.approvedBySubject !== "string" || typeof row.keyId !== "string" ||
            !(row.challengeBytes instanceof Uint8Array) ||
            (typeof row.expiresAt !== "string" && typeof row.expiresAt !== "number") ||
            typeof row.publicKeyPem !== "string" ||
            typeof row.fingerprintSha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.fingerprintSha256)) {
          throw new Error("Axiom pairing challenge lookup returned an invalid result.");
        }

        let publicKey: KeyObject;
        try {
          publicKey = createPublicKey(row.publicKeyPem);
          if (publicKey.asymmetricKeyType !== "ed25519" ||
              axiomRuntimePublicKeyFingerprint(row.publicKeyPem) !== row.fingerprintSha256) {
            return { kind: "invalid_public_key" as const };
          }
        } catch {
          return { kind: "invalid_public_key" as const };
        }

        const challenge: AxiomRuntimePairingChallenge = {
          challengeId: row.challengeId,
          runtimeId: row.runtimeId,
          tenantId: row.tenantId,
          workspaceId: row.workspaceId,
          approvedBySubject: row.approvedBySubject,
          keyId: row.keyId,
          challenge: Buffer.from(row.challengeBytes).toString("base64url"),
          expiresAt: Number(row.expiresAt),
        };
        if (!verifyAxiomRuntimePairingProof(challenge, input.signature, publicKey)) {
          return { kind: "invalid_proof" as const };
        }

        const completion = await client.query(
          `SELECT runtime_id::text AS "runtimeId",
                  display_label AS "displayLabel",
                  key_id AS "keyId",
                  fingerprint_sha256 AS "fingerprintSha256",
                  status
           FROM axiom_private.operator_complete_pairing_challenge($1::uuid, $2::uuid, $3::uuid)`,
          [access.tenantId, access.workspaceId, input.challengeId],
        );
        const paired = completion.rows[0] as Record<string, unknown> | undefined;
        if (!paired || paired.runtimeId !== runtimeId || paired.status !== "active" ||
            typeof paired.displayLabel !== "string" || paired.keyId !== row.keyId ||
            paired.fingerprintSha256 !== row.fingerprintSha256) {
          throw new Error("Axiom pairing completion returned an invalid result.");
        }
        return {
          kind: "paired" as const,
          runtimeId: paired.runtimeId,
          displayLabel: paired.displayLabel,
          keyId: paired.keyId,
          fingerprintSha256: paired.fingerprintSha256,
        };
      },
    );

    if (result.kind === "forbidden") {
      return privateJson({ error: "Only workspace owners and admins can complete Axiom pairing." }, { status: 403 });
    }
    if (result.kind === "invalid_public_key") {
      return privateJson({ error: "The stored Axiom public key is invalid." }, { status: 409 });
    }
    if (result.kind === "invalid_proof") {
      return privateJson({ error: "The Axiom host proof-of-possession is invalid." }, { status: 400 });
    }
    return privateJson({
      paired: true,
      runtime: {
        runtimeId: result.runtimeId,
        displayLabel: result.displayLabel,
        status: "active",
        keyId: result.keyId,
        fingerprintSha256: result.fingerprintSha256,
      },
    }, { status: 200 });
  } catch (error) {
    const mapped = tenantError(error);
    if (mapped) return mapped;
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "An active workspace owner or admin is required." }, { status: 403 });
    if (code === "P0002") return privateJson({ error: "The Axiom pairing challenge was not found." }, { status: 404 });
    if (code === "55000") return privateJson({ error: "The Axiom pairing challenge is expired, consumed, or no longer valid." }, { status: 409 });
    return privateJson({ error: "Axiom pairing could not be completed." }, { status: 503 });
  }
}
