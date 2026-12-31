import type { DatabaseTransactionClient } from "./transaction.js";

const TENANT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidTenantId(value: string): boolean {
  return TENANT_ID_PATTERN.test(value);
}

const MEMBERSHIP_ROLES = ["owner", "admin", "member", "viewer"] as const;

export type TenantMembershipRole = (typeof MEMBERSHIP_ROLES)[number];

export interface ActiveTenantMembership {
  tenantId: string;
  userSubject: string;
  role: TenantMembershipRole;
}

/**
 * Resolve authorization from the application-owned membership table.
 *
 * Call this inside the same database transaction as the protected operation.
 * A valid identity-provider token alone does not grant tenant access.
 */
export async function findActiveTenantMembership(
  client: DatabaseTransactionClient,
  tenantId: string,
  userSubject: string,
): Promise<ActiveTenantMembership | null> {
  if (!isValidTenantId(tenantId)) {
    throw new Error("Tenant membership lookup requires a valid tenant ID.");
  }
  if (userSubject.length < 1 || userSubject.length > 255) {
    throw new Error("Tenant membership lookup requires a valid user subject.");
  }

  const result = await client.query(
    `SELECT
       membership.tenant_id AS "tenantId",
       membership.user_subject AS "userSubject",
       membership.role AS "role"
     FROM app.tenant_memberships AS membership
     INNER JOIN app.tenants AS tenant
       ON tenant.id = membership.tenant_id
     WHERE membership.tenant_id = $1::uuid
       AND membership.user_subject = $2
       AND membership.status = 'active'
       AND tenant.status = 'active'
     LIMIT 1
`,
    [tenantId, userSubject],
  );

  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  if (
    row.tenantId !== tenantId ||
    row.userSubject !== userSubject ||
    typeof row.role !== "string" ||
    !MEMBERSHIP_ROLES.includes(row.role as TenantMembershipRole)
  ) {
    throw new Error("Tenant membership lookup returned an invalid record.");
  }

  return {
    tenantId,
    userSubject,
    role: row.role as TenantMembershipRole,
  };
}


/**
 * Lists the caller's active tenant memberships in stable order.
 *
 * Use this inside the same serializable transaction as tenant selection or
 * first-tenant bootstrap. Membership and tenant rows are share-locked so a
 * concurrent revocation or suspension cannot pass unnoticed mid-transaction.
 */
/**
 * The join to app.tenants intentionally invokes its signed-context RLS
 * directory policy. That SECURITY DEFINER verifier takes FOR SHARE locks on
 * the membership and tenant rows; the runtime role must not be granted direct
 * row-lock privileges on these authorization tables.
 */
export async function listActiveTenantMemberships(
  client: DatabaseTransactionClient,
  userSubject: string,
): Promise<ActiveTenantMembership[]> {
  if (
    userSubject.length < 1 ||
    userSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(userSubject)
  ) {
    throw new Error("Tenant membership lookup requires a valid user subject.");
  }

  const result = await client.query(
    `SELECT
       membership.tenant_id AS "tenantId",
       membership.user_subject AS "userSubject",
       membership.role AS "role"
     FROM app.tenant_memberships AS membership
     INNER JOIN app.tenants AS tenant
       ON tenant.id = membership.tenant_id
     WHERE membership.user_subject = $1
       AND membership.status = 'active'
       AND tenant.status = 'active'
     ORDER BY membership.created_at ASC, membership.tenant_id ASC
`,
    [userSubject],
  );

  return result.rows.map((value) => {
    const row = value as Record<string, unknown>;
    if (
      typeof row.tenantId !== "string" ||
      !isValidTenantId(row.tenantId) ||
      row.userSubject !== userSubject ||
      typeof row.role !== "string" ||
      !MEMBERSHIP_ROLES.includes(row.role as TenantMembershipRole)
    ) {
      throw new Error("Tenant membership lookup returned an invalid record.");
    }
    return {
      tenantId: row.tenantId,
      userSubject,
      role: row.role as TenantMembershipRole,
    };
  });
}
