import { createHash, randomUUID } from "node:crypto";
import type { DatabaseTransactionClient } from "./transaction.js";

export type TenantProvisioningErrorCode =
  | "invalid_input"
  | "idempotency_conflict"
  | "tenant_creation_incomplete"
  | "tenant_not_active"
  | "not_authorized"
  | "storage_invariant";

export class TenantProvisioningError extends Error {
  constructor(
    readonly code: TenantProvisioningErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TenantProvisioningError";
  }
}

export interface CreateTenantInput {
  /** Subject from a successfully verified Neon Managed Better Auth JWT. */
  userSubject: string;
  /** Client-generated Idempotency-Key, scoped to this verified user. */
  requestKey: string;
  name: string;
}

export interface CreateTenantResult {
  tenantId: string;
  name: string;
  role: "owner";
  created: boolean;
}

interface TenantCreationRequestRow {
  payloadHash: string;
  status: "pending" | "completed";
  tenantId: string | null;
  tenantName: string | null;
  tenantStatus: string | null;
  membershipStatus: string | null;
}

function validateOpaqueIdentifier(
  value: string,
  name: string,
  maxLength: number,
): void {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > maxLength ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new TenantProvisioningError("invalid_input", `${name} is invalid.`);
  }
}

function normalizeTenantName(value: string): string {
  if (typeof value !== "string") {
    throw new TenantProvisioningError("invalid_input", "Tenant name is required.");
  }
  const name = value.normalize("NFC").trim();
  const length = Array.from(name).length;
  if (
    length < 1 ||
    length > 160 ||
    /[\u0000-\u001f\u007f]/.test(name)
  ) {
    throw new TenantProvisioningError(
      "invalid_input",
      "Tenant name must contain 1 to 160 characters and no control characters.",
    );
  }
  return name;
}

/**
 * Creates a tenant and its first owner membership atomically.
 *
 * This function accepts only an already-verified identity subject. The caller
 * must derive userSubject from the authenticated request, never from request
 * JSON or model tool arguments. Run it inside the corresponding authenticated transaction.
 */
export async function createTenantForUser(
  client: DatabaseTransactionClient,
  input: CreateTenantInput,
): Promise<CreateTenantResult> {
  validateOpaqueIdentifier(input.userSubject, "userSubject", 255);
  validateOpaqueIdentifier(input.requestKey, "requestKey", 200);
  const name = normalizeTenantName(input.name);
  const payloadHash = createHash("sha256")
    .update(JSON.stringify({ name }), "utf8")
    .digest("hex");

  const reservation = await client.query(
    `INSERT INTO app.tenant_creation_requests (
       user_subject, request_key, payload_hash
     ) VALUES ($1, $2, $3)
     ON CONFLICT (user_subject, request_key) DO NOTHING
     RETURNING request_key`,
    [input.userSubject, input.requestKey, payloadHash],
  );
  const ownsReservation = reservation.rowCount === 1;

  const requestResult = await client.query(
    `SELECT
       r.payload_hash AS "payloadHash",
       r.status,
       r.tenant_id AS "tenantId",
       t.name AS "tenantName",
       t.status AS "tenantStatus",
       m.status AS "membershipStatus"
     FROM app.tenant_creation_requests r
     LEFT JOIN app.tenants t ON t.id = r.tenant_id
     LEFT JOIN app.tenant_memberships m
       ON m.tenant_id = r.tenant_id
      AND m.user_subject = r.user_subject
     WHERE r.user_subject = $1
       AND r.request_key = $2
     FOR UPDATE OF r`,
    [input.userSubject, input.requestKey],
  );
  const request = requestResult.rows[0] as TenantCreationRequestRow | undefined;
  if (!request) {
    throw new TenantProvisioningError(
      "storage_invariant",
      "Tenant creation reservation could not be read back.",
    );
  }
  if (request.payloadHash !== payloadHash) {
    throw new TenantProvisioningError(
      "idempotency_conflict",
      "This tenant creation key is already bound to a different request.",
    );
  }

  if (request.status === "completed") {
    if (
      !request.tenantId ||
      !request.tenantName ||
      request.tenantStatus !== "active"
    ) {
      throw new TenantProvisioningError(
        "tenant_not_active",
        "The tenant created by this request is no longer active.",
      );
    }
    if (request.membershipStatus !== "active") {
      throw new TenantProvisioningError(
        "not_authorized",
        "The user's owner membership is no longer active.",
      );
    }
    return {
      tenantId: request.tenantId,
      name: request.tenantName,
      role: "owner",
      created: false,
    };
  }

  if (request.status !== "pending" || !ownsReservation) {
    throw new TenantProvisioningError(
      "tenant_creation_incomplete",
      "An earlier tenant creation attempt did not finish. Manual reconciliation is required.",
    );
  }

  const tenantId = randomUUID();
  await client.query(
    "INSERT INTO app.tenants (id, name) VALUES ($1::uuid, $2)",
    [tenantId, name],
  );
  await client.query(
    `INSERT INTO app.tenant_memberships (
       tenant_id, user_subject, role, status
     ) VALUES ($1::uuid, $2, 'owner', 'active')`,
    [tenantId, input.userSubject],
  );

  const completed = await client.query(
    `UPDATE app.tenant_creation_requests
     SET tenant_id = $3::uuid,
         status = 'completed'
     WHERE user_subject = $1
       AND request_key = $2
       AND payload_hash = $4
       AND status = 'pending'
     RETURNING tenant_id`,
    [input.userSubject, input.requestKey, tenantId, payloadHash],
  );
  if (completed.rowCount !== 1) {
    throw new TenantProvisioningError(
      "storage_invariant",
      "Tenant creation reservation could not be finalized.",
    );
  }

  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, event_type, details
     ) VALUES (
       $1::uuid, $2, 'tenant.created',
       jsonb_build_object('name', $3::text, 'requestKey', $4::text)
     )`,
    [tenantId, input.userSubject, name, input.requestKey],
  );

  return {
    tenantId,
    name,
    role: "owner",
    created: true,
  };
}
