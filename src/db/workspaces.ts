import {
  isValidTenantId,
  type TenantMembershipRole,
} from "./tenant-memberships.js";
import type { DatabaseTransactionClient } from "./transaction.js";
import { parseRepositoryTarget } from "../security/repository-target.js";

export interface ActiveWorkspaceAccess {
  tenantId: string;
  workspaceId: string;
  repositoryUrl: string;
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
       workspace.repository_url AS "repositoryUrl",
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
    typeof row.repositoryUrl !== "string" ||
    row.repositoryUrl.length < 1 ||
    row.repositoryUrl.length > 2048 ||
    typeof row.status !== "string" ||
    !["active", "quarantined", "archived"].includes(row.status) ||
    typeof row.role !== "string" ||
    !["owner", "admin", "member", "viewer"].includes(row.role)
  ) {
    throw new Error("Workspace access lookup returned an invalid record.");
  }

  let repositoryUrl: string;
  try {
    repositoryUrl = parseRepositoryTarget(row.repositoryUrl as string).canonical;
  } catch {
    throw new Error("Workspace access lookup returned an invalid record.");
  }
  return {
    tenantId,
    workspaceId,
    repositoryUrl,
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
       workspace.repository_url AS "repositoryUrl",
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
      typeof row.repositoryUrl !== "string" ||
      row.repositoryUrl.length < 1 ||
      row.repositoryUrl.length > 2048 ||
      row.status !== "active" ||
      typeof row.role !== "string" ||
      !["owner", "admin", "member", "viewer"].includes(row.role)
    ) {
      throw new Error("Workspace list returned an invalid record.");
    }
    let repositoryUrl: string;
    try {
      repositoryUrl = parseRepositoryTarget(row.repositoryUrl as string).canonical;
    } catch {
      throw new Error("Workspace list returned an invalid record.");
    }
    return {
      tenantId,
      workspaceId: row.workspaceId,
      repositoryUrl,
      userSubject,
      role: row.role as TenantMembershipRole,
      status: "active",
    };
  });
}

/** Reads the durable revision and active-operation state for an authorized member. */
export async function getWorkspaceDatabaseRevisionState(
  client: DatabaseTransactionClient,
  tenantId: string,
  workspaceId: string,
  userSubject: string,
  expectedRepositoryUrl: string,
): Promise<{ revision: number; stable: boolean; leaseValid: boolean | null }> {
  const access = await findWorkspaceAccess(client, tenantId, workspaceId, userSubject);
  if (!access || access.status !== "active" || access.repositoryUrl !== parseRepositoryTarget(expectedRepositoryUrl).canonical) {
    throw new Error("An active workspace membership is required to read its revision.");
  }
  const result = await client.query(
    `SELECT
       revision::text AS revision,
       active_operation_id AS "activeOperationId",
       CASE WHEN active_operation_id IS NULL THEN NULL ELSE (lease_expires_at > now()) END AS "leaseValid"
     FROM app.workspaces
     WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'active'
     FOR SHARE`,
    [tenantId, workspaceId],
  );
  const row = result.rows[0] as {
    revision?: unknown;
    activeOperationId?: unknown;
    leaseValid?: unknown;
  } | undefined;
  const revision = typeof row?.revision === "string" ? Number(row.revision) : NaN;
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new Error("The durable workspace revision is invalid.");
  }
  return {
    revision,
    stable: row?.activeOperationId === null,
    leaseValid: typeof row?.leaseValid === "boolean" ? row.leaseValid : null,
  };
}

/** Reads only the durable revision number for callers that do not need lock state. */
export async function getWorkspaceDatabaseRevision(
  client: DatabaseTransactionClient,
  tenantId: string,
  workspaceId: string,
  userSubject: string,
  expectedRepositoryUrl: string,
): Promise<number> {
  const state = await getWorkspaceDatabaseRevisionState(
    client,
    tenantId,
    workspaceId,
    userSubject,
    expectedRepositoryUrl,
  );
  return state.revision;
}
