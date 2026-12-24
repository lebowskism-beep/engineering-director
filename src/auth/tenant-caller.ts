import type { SessionContext } from "eve/context";
import {
  isValidTenantId,
  type TenantMembershipRole,
} from "../db/tenant-memberships.js";

export class TenantCallerError extends Error {
  constructor(
    readonly code: "tenant_scope_invalid" | "workspace_scope_missing",
    message: string,
  ) {
    super(message);
    this.name = "TenantCallerError";
  }
}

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
    throw new TenantCallerError("tenant_scope_invalid", "An authenticated tenant user is required.");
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
}

/** Requires a workspace that the route AuthFn already verified for this user. */
export function requireWorkspaceCaller(ctx: SessionContext): WorkspaceCaller {
  const caller = requireTenantCaller(ctx);
  const workspaceId = ctx.session.auth.current?.attributes.workspaceId;
  if (typeof workspaceId !== "string" || !isValidTenantId(workspaceId)) {
    throw new TenantCallerError("workspace_scope_missing", "An authenticated workspace user is required.");
  }
  return { ...caller, workspaceId };
}
