import {
  isValidTenantId,
  type TenantMembershipRole,
} from "./tenant-memberships.js";
import type { DatabaseTransactionClient } from "./transaction.js";

export interface ActiveWorkspaceAccess {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  role: TenantMembershipRole;
  status: "active" | "quarantined" | "archived";
}

/**
 * Verifies workspace access using the tenant membership and workspace rows
 * in one transaction. Share locks prevent concurrent revocation/archive from
 * racing the authorization decision.
 */
export async function findWorkspaceAccess(
  client: DatabaseTransactionClient,
  tenantId: string,
  workspaceId: string,
  userSubject: string,
): Promise<ActiveWorkspaceAccess | null> {
  if (
    !isValidTenantId(tenantId) ||
    !isValidTenantId(workspaceId) ||
    userSubject.length < 1 ||
    userSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(userSubject)
  ) {
    throw new Error("Workspace access lookup requires valid tenant, workspace, and user IDs.");
  }

  const result = await client.query(
    `SELECT
       workspace.id AS "workspaceId",
       workspace.status,
       membership.role
     FROM app.workspaces AS workspace
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = workspace.tenant_id
     INNER JOIN app.tenants AS tenant
       ON tenant.id = workspace.tenant_id
     WHERE workspace.tenant_id = $1::uuid
       AND workspace.id = $2::uuid
       AND membership.user_subject = $3
       AND membership.status = 'active'
       AND tenant.status = 'active'
     FOR SHARE OF workspace, membership, tenant`,
    [tenantId, workspaceId, userSubject],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  if (
    row.workspaceId !== workspaceId ||
    typeof row.status !== "string" ||
    !["active", "quarantined", "archived"].includes(row.status) ||
    typeof row.role !== "string" ||
    !["owner", "admin", "member", "viewer"].includes(row.role)
  ) {
    throw new Error("Workspace access lookup returned an invalid record.");
  }

  return {
    tenantId,
    workspaceId,
    userSubject,
    role: row.role as TenantMembershipRole,
    status: row.status as ActiveWorkspaceAccess["status"],
  };
}


/**
 * Lists active workspaces visible to one active tenant member in stable order.
 * Share locks keep workspace archival and membership revocation from racing
 * the caller's automatic single-workspace selection.
 */
export async function listActiveWorkspaces(
  client: DatabaseTransactionClient,
  tenantId: string,
  userSubject: string,
): Promise<ActiveWorkspaceAccess[]> {
  if (
    !isValidTenantId(tenantId) ||
    userSubject.length < 1 ||
    userSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(userSubject)
  ) {
    throw new Error("Workspace list requires valid tenant and user IDs.");
  }

  const result = await client.query(
    `SELECT
       workspace.id AS "workspaceId",
       workspace.status,
       membership.role
     FROM app.workspaces AS workspace
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = workspace.tenant_id
     INNER JOIN app.tenants AS tenant
       ON tenant.id = workspace.tenant_id
     WHERE workspace.tenant_id = $1::uuid
       AND membership.user_subject = $2
       AND membership.status = 'active'
       AND tenant.status = 'active'
       AND workspace.status = 'active'
     ORDER BY workspace.created_at ASC, workspace.id ASC
     FOR SHARE OF workspace, membership, tenant`,
    [tenantId, userSubject],
  );

  return result.rows.map((value) => {
    const row = value as Record<string, unknown>;
    if (
      typeof row.workspaceId !== "string" ||
      !isValidTenantId(row.workspaceId) ||
      row.status !== "active" ||
      typeof row.role !== "string" ||
      !["owner", "admin", "member", "viewer"].includes(row.role)
    ) {
      throw new Error("Workspace list returned an invalid record.");
    }
    return {
      tenantId,
      workspaceId: row.workspaceId,
      userSubject,
      role: row.role as TenantMembershipRole,
      status: "active",
    };
  });
}
