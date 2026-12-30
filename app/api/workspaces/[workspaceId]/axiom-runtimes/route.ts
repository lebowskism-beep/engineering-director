import { createPublicKey, randomBytes } from "node:crypto";
import { axiomRuntimePublicKeyFingerprint } from "../../../../../src/axiom/runtime-pairing.js";
import { authenticateNeonUser } from "../../../../../src/auth/neon-managed-auth.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../../src/db/workspace-transaction.js";
import { TenantSelectionError } from "../../../../../src/web/tenant-context.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const ALLOWED_FIELDS = new Set([
  "idempotencyKey", "displayLabel", "runtimeVersion", "environment", "instanceId", "keyId", "publicKeyPem",
]);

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
  // Safe reads do not mutate state and browsers commonly omit Origin on same-origin GETs.
  if (!origin) return request.method === "GET" || request.method === "HEAD";
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function validWorkspaceId(value: string): boolean {
  return UUID.test(value);
}

function validOptionalText(value: unknown, max: number): value is string | null | undefined {
  return value === undefined || value === null ||
    (typeof value === "string" && value.length >= 1 && value.length <= max &&
      value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
}

function parseRegistrationBody(value: unknown): {
  idempotencyKey: string;
  displayLabel: string;
  runtimeVersion: string | null;
  environment: string | null;
  instanceId: string | null;
  keyId: string;
  publicKeyPem: string;
} | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !ALLOWED_FIELDS.has(key))) return null;
  if (
    typeof record.idempotencyKey !== "string" || !UUID.test(record.idempotencyKey) ||
    typeof record.displayLabel !== "string" ||
    record.displayLabel.length < 1 || record.displayLabel.length > 80 ||
    record.displayLabel !== record.displayLabel.trim() ||
    /[\u0000-\u001f\u007f]/.test(record.displayLabel) ||
    typeof record.keyId !== "string" || !KEY_ID.test(record.keyId) ||
    typeof record.publicKeyPem !== "string" || record.publicKeyPem.length < 100 || record.publicKeyPem.length > 512 ||
    !validOptionalText(record.runtimeVersion, 80) ||
    !validOptionalText(record.environment, 80) ||
    !validOptionalText(record.instanceId, 160)
  ) return null;

  return {
    idempotencyKey: record.idempotencyKey,
    displayLabel: record.displayLabel,
    runtimeVersion: typeof record.runtimeVersion === "string" ? record.runtimeVersion : null,
    environment: typeof record.environment === "string" ? record.environment : null,
    instanceId: typeof record.instanceId === "string" ? record.instanceId : null,
    keyId: record.keyId,
    publicKeyPem: record.publicKeyPem,
  };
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

/** Lists pending and granted Axiom runtimes for this exact workspace. */
export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const { workspaceId } = await context.params;
  if (!validWorkspaceId(workspaceId)) {
    return privateJson({ error: "A valid workspace identifier is required." }, { status: 400 });
  }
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
        if (access.role !== "owner" && access.role !== "admin") return { kind: "forbidden" as const };
        const listed = await client.query(
          `SELECT runtime_id::text AS "runtimeId",
                  display_label AS "displayLabel",
                  runtime_version AS "runtimeVersion",
                  environment,
                  instance_id AS "instanceId",
                  runtime_status AS "runtimeStatus",
                  last_seen_at::text AS "lastSeenAt",
                  key_id AS "keyId",
                  fingerprint_sha256 AS "fingerprintSha256",
                  key_status AS "keyStatus",
                  challenge_id::text AS "challengeId",
                  approved_by_subject AS "approvedBySubject",
                  challenge_status AS "challengeStatus",
                  challenge_expires_at::text AS "challengeExpiresAt",
                  grant_id::text AS "grantId",
                  capabilities,
                  grant_status AS "grantStatus",
                  grant_expires_at::text AS "grantExpiresAt"
           FROM axiom_private.operator_list_workspace_runtime_status($1::uuid, $2::uuid)`,
          [access.tenantId, access.workspaceId],
        );
        const runtimes = listed.rows.map((value) => {
          if (value === null || typeof value !== "object" || Array.isArray(value)) {
            throw new Error("Axiom runtime status query returned a non-object row.");
          }
          const row = value as Record<string, unknown>;
          if (typeof row.runtimeId !== "string" || !UUID.test(row.runtimeId) ||
              typeof row.displayLabel !== "string" ||
              typeof row.runtimeStatus !== "string" ||
              !["pending", "active", "paused", "revoked"].includes(row.runtimeStatus) ||
              (row.keyStatus !== null && row.keyStatus !== undefined &&
                (typeof row.keyStatus !== "string" || !["pending", "active", "retired", "revoked"].includes(row.keyStatus))) ||
              (row.challengeStatus !== null && row.challengeStatus !== undefined &&
                (typeof row.challengeStatus !== "string" || !["pending", "consumed", "expired", "revoked"].includes(row.challengeStatus))) ||
              (row.grantStatus !== null && row.grantStatus !== undefined &&
                (typeof row.grantStatus !== "string" || !["active", "revoked", "expired"].includes(row.grantStatus))) ||
              (row.capabilities !== null && row.capabilities !== undefined &&
                (!Array.isArray(row.capabilities) || row.capabilities.some((value) => typeof value !== "string")))) {
            throw new Error("Axiom runtime status query returned an invalid row.");
          }
          return {
            runtimeId: row.runtimeId,
            displayLabel: row.displayLabel,
            runtimeVersion: row.runtimeVersion,
            environment: row.environment,
            instanceId: row.instanceId,
            runtimeStatus: row.runtimeStatus,
            lastSeenAt: row.lastSeenAt,
            keyId: row.keyId,
            fingerprintSha256: row.fingerprintSha256,
            keyStatus: row.keyStatus,
            challengeId: row.challengeId,
            approvedBySubject: row.approvedBySubject,
            challengeStatus: row.challengeStatus,
            challengeExpiresAt: row.challengeExpiresAt,
            grantId: row.grantId,
            capabilities: row.capabilities,
            grantStatus: row.grantStatus,
            grantExpiresAt: row.grantExpiresAt,
          };
        });
        return { kind: "listed" as const, runtimes };
      },
    );
    if (result.kind === "forbidden") {
      return privateJson({ error: "Only workspace owners and admins can view Axiom runtimes." }, { status: 403 });
    }
    return privateJson({ runtimes: result.runtimes }, { status: 200 });
  } catch (error) {
    const mapped = tenantError(error);
    if (mapped) return mapped;
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "An active workspace owner or admin is required." }, { status: 403 });
    return privateJson({ error: "Axiom runtime status could not be loaded." }, { status: 503 });
  }
}

/** Registers a pending Axiom runtime and creates its operator-bound pairing challenge. */
export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  const { workspaceId } = await context.params;
  if (!validWorkspaceId(workspaceId)) {
    return privateJson({ error: "A valid workspace identifier is required." }, { status: 400 });
  }

  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }

  let bodyText: string;
  try {
    bodyText = await readBoundedRequestText(request, 4_096);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(bodyText);
  } catch {
    return privateJson({ error: "The Axiom runtime registration request is invalid." }, { status: 400 });
  }
  const input = parseRegistrationBody(parsedBody);
  if (!input) {
    return privateJson({ error: "The Axiom runtime registration request does not match the supported schema." }, { status: 400 });
  }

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

        let canonicalPublicKey: string;
        let fingerprintSha256: string;
        try {
          const publicKey = createPublicKey(input.publicKeyPem);
          if (publicKey.asymmetricKeyType !== "ed25519") {
            return { kind: "invalid_public_key" as const };
          }
          canonicalPublicKey = publicKey.export({ type: "spki", format: "pem" }).toString();
          fingerprintSha256 = axiomRuntimePublicKeyFingerprint(canonicalPublicKey);
        } catch {
          return { kind: "invalid_public_key" as const };
        }

        const challengeBytes = randomBytes(32);
        const registration = await client.query(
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
                  runtime_status AS "runtimeStatus",
                  key_status AS "keyStatus",
                  challenge_status AS "challengeStatus",
                  replayed
           FROM axiom_private.operator_create_pairing_challenge_idempotent(
             $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text,
             $6::text, $7::text, $8::bytea, $9::text, $10::text, $11::text
           )`,
          [
            access.tenantId,
            access.workspaceId,
            input.idempotencyKey,
            input.keyId,
            input.displayLabel,
            canonicalPublicKey,
            fingerprintSha256,
            challengeBytes,
            input.runtimeVersion,
            input.environment,
            input.instanceId,
          ],
        );
        const row = registration.rows[0] as Record<string, unknown> | undefined;
        const challengeExpiresAt = row && typeof row.expiresAt === "string" ? new Date(row.expiresAt) : null;
        if (!row || typeof row.runtimeId !== "string" || !UUID.test(row.runtimeId) ||
            typeof row.challengeId !== "string" || !UUID.test(row.challengeId) ||
            row.tenantId !== access.tenantId || row.workspaceId !== access.workspaceId ||
            typeof row.approvedBySubject !== "string" ||
            row.keyId !== input.keyId ||
            typeof row.publicKeyPem !== "string" || row.publicKeyPem !== canonicalPublicKey ||
            typeof row.fingerprintSha256 !== "string" || row.fingerprintSha256 !== fingerprintSha256 ||
            !/^[0-9a-f]{64}$/.test(row.fingerprintSha256) ||
            !(row.challengeBytes instanceof Uint8Array) ||
            typeof row.expiresAt !== "string" || !challengeExpiresAt || !Number.isFinite(challengeExpiresAt.getTime()) ||
            typeof row.runtimeStatus !== "string" || !["pending", "active", "paused", "revoked"].includes(row.runtimeStatus) ||
            typeof row.keyStatus !== "string" || !["pending", "active", "retired", "revoked"].includes(row.keyStatus) ||
            typeof row.challengeStatus !== "string" || !["pending", "consumed", "expired", "revoked"].includes(row.challengeStatus) ||
            typeof row.replayed !== "boolean") {
          throw new Error("Axiom runtime registration returned an invalid database result.");
        }
        return {
          kind: "registered" as const,
          runtimeId: row.runtimeId,
          challengeId: row.challengeId,
          tenantId: row.tenantId,
          workspaceId: row.workspaceId,
          approvedBySubject: row.approvedBySubject,
          challenge: Buffer.from(row.challengeBytes).toString("base64url"),
          keyId: row.keyId,
          fingerprintSha256: row.fingerprintSha256,
          expiresAt: challengeExpiresAt.toISOString(),
          runtimeStatus: row.runtimeStatus,
          keyStatus: row.keyStatus,
          challengeStatus: row.challengeStatus,
          replayed: row.replayed,
        };
      },
    );

    if (result.kind === "invalid_public_key") {
      return privateJson({ error: "A valid Ed25519 public key is required." }, { status: 400 });
    }
    if (result.kind === "forbidden") {
      return privateJson({ error: "Only workspace owners and admins can register Axiom runtimes." }, { status: 403 });
    }
    return privateJson({
      registered: true,
      runtime: {
        runtimeId: result.runtimeId,
        status: result.runtimeStatus,
        keyStatus: result.keyStatus,
        keyId: result.keyId,
        fingerprintSha256: result.fingerprintSha256,
      },
      pairingChallenge: {
        challengeId: result.challengeId,
        runtimeId: result.runtimeId,
        status: result.challengeStatus,
        tenantId: result.tenantId,
        workspaceId: result.workspaceId,
        approvedBySubject: result.approvedBySubject,
        keyId: result.keyId,
        challenge: result.challenge,
        expiresAt: result.expiresAt,
      },
      replayed: result.replayed,
    }, { status: result.replayed ? 200 : 201 });
  } catch (error) {
    const mapped = tenantError(error);
    if (mapped) return mapped;
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "An active workspace owner or admin is required." }, { status: 403 });
    if (code === "23505") return privateJson({ error: "The Axiom registration idempotency key conflicts with an earlier request." }, { status: 409 });
    if (code === "22023") return privateJson({ error: "The Axiom runtime registration request is invalid." }, { status: 400 });
    if (code === "55000") return privateJson({ error: "An active Axiom pairing challenge already exists for this operator and workspace." }, { status: 409 });
    return privateJson({ error: "The Axiom runtime could not be registered." }, { status: 503 });
  }
}
