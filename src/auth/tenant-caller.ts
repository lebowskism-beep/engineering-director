import type { SessionContext } from "eve/context";
import {
  isValidTenantId,
  type TenantMembershipRole,
} from "../db/tenant-memberships.js";
import { parseRepositoryTarget } from "../security/repository-target.js";

export interface TenantCaller {
  tenantId: string;
  userSubject: string;
  tenantRole: TenantMembershipRole;
  principalId: string;
}

/**
 * Read tenant identity only from Eve's verified route-auth context.
 * Never accept tenant IDs or user IDs from model tool arguments.
 */
export function requireTenantCaller(ctx: SessionContext): TenantCaller {
  const current = ctx.session.auth.current;
  const attributes = current?.attributes;
  const tenantId = attributes?.tenantId;
  const userSubject = attributes?.userSubject;
  const tenantRole = attributes?.tenantRole;

  if (
    current?.principalType !== "user" ||
    typeof tenantId !== "string" ||
    !isValidTenantId(tenantId) ||
    typeof userSubject !== "string" ||
    userSubject.length < 1 ||
    userSubject.length > 255 ||
    typeof tenantRole !== "string" ||
    !["owner", "admin", "member", "viewer"].includes(tenantRole) ||
    current.principalId !== `${tenantId}:${userSubject}`
  ) {
    throw new Error("An authenticated tenant user is required.");
  }

  return {
    tenantId,
    userSubject,
    tenantRole: tenantRole as TenantMembershipRole,
    principalId: current.principalId,
  };
}


export interface WorkspaceCaller extends TenantCaller {
  workspaceId: string;
  repositoryUrl: string;
}

/** Requires a workspace that the route AuthFn already verified for this user. */
export function requireWorkspaceCaller(ctx: SessionContext): WorkspaceCaller {
  const caller = requireTenantCaller(ctx);
  const attributes = ctx.session.auth.current?.attributes;
  const workspaceId = attributes?.workspaceId;
  const workspaceRepositoryUrl = attributes?.workspaceRepositoryUrl;
  if (
    typeof workspaceId !== "string" ||
    !isValidTenantId(workspaceId) ||
    typeof workspaceRepositoryUrl !== "string" ||
    workspaceRepositoryUrl.length < 1 ||
    workspaceRepositoryUrl.length > 2048
  ) {
    throw new Error("An authenticated workspace user is required.");
  }
  let repositoryUrl: string;
  try {
    repositoryUrl = parseRepositoryTarget(workspaceRepositoryUrl).canonical;
  } catch {
    throw new Error("An authenticated workspace user is required.");
  }
  return { ...caller, workspaceId, repositoryUrl };
}

/** Bind a repository-scoped operation to the repository stored on the verified workspace row. */
export function requireWorkspaceRepository(
  ctx: SessionContext,
  requestedRepository: string,
): WorkspaceCaller {
  const caller = requireWorkspaceCaller(ctx);
  const requested = parseRepositoryTarget(requestedRepository).canonical;
  if (requested !== caller.repositoryUrl) {
    throw new Error("The requested repository does not match the selected workspace.");
  }
  return caller;
}
