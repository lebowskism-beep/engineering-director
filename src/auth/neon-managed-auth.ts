import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTVerifyGetKey,
} from "jose";
import {
  ForbiddenError,
  HttpError,
  UnauthenticatedError,
  type AuthFn,
} from "eve/channels/auth";
import {
  findActiveTenantMembership,
  isValidTenantId,
  listActiveTenantMemberships,
  type ActiveTenantMembership,
} from "../db/tenant-memberships.js";
import { createTenantForUser, TenantProvisioningError } from "../db/tenant-provisioning.js";
import {
  findWorkspaceAccess,
  listActiveWorkspaces,
  type ActiveWorkspaceAccess,
} from "../db/workspaces.js";
import { withDatabaseTransaction } from "../db/transaction.js";
import { getUserModelPreference } from "../db/model-preferences.js";
import { DEFAULT_AGENT_MODEL, type AgentModelId } from "../ai/model-catalog.js";

const MAX_USER_SUBJECT_LENGTH = 255;
const TENANT_HEADER = "x-engineering-director-tenant";
const WORKSPACE_HEADER = "x-engineering-director-workspace";
const FIRST_PERSONAL_TENANT_REQUEST_KEY = "first-personal-tenant-v1";
const FIRST_PERSONAL_TENANT_NAME = "Personal workspace";

let cachedJwksUrl: string | undefined;
let cachedJwks: ReturnType<typeof createRemoteJWKSet> | undefined;

function getJwks(): ReturnType<typeof createRemoteJWKSet> {
  const configuredUrl = process.env.NEON_AUTH_JWKS_URL;
  if (!configuredUrl) {
    throw new Error("Neon Managed Better Auth JWKS URL is not configured.");
  }

  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    throw new Error("Neon Managed Better Auth JWKS URL is invalid.");
  }

  if (url.protocol !== "https:") {
    throw new Error("Neon Managed Better Auth JWKS URL must use HTTPS.");
  }

  if (!cachedJwks || cachedJwksUrl !== configuredUrl) {
    cachedJwks = createRemoteJWKSet(url);
    cachedJwksUrl = configuredUrl;
  }

  return cachedJwks;
}

function getAuthIssuer(env: NodeJS.ProcessEnv = process.env): string {
  const configuredUrl = env.NEON_AUTH_BASE_URL;
  if (!configuredUrl) {
    throw new Error("Neon Managed Better Auth base URL is not configured.");
  }
  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    throw new Error("Neon Managed Better Auth base URL is invalid.");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Neon Managed Better Auth base URL must be a clean HTTPS URL.");
  }
  const normalized = url.toString();
  return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

function readBearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (!authorization) return null;

  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization.trim());
  return match?.[1] ?? null;
}

export async function verifyNeonAccessToken(
  token: string,
  jwks: JWTVerifyGetKey,
  issuer: string,
  audience: string = issuer,
): Promise<{ userSubject: string }> {
  const { payload } = await jwtVerify(token, jwks, {
    algorithms: ["EdDSA"],
    issuer,
    audience,
    requiredClaims: ["iss", "aud", "sub", "exp"],
  });

  if (
    typeof payload.sub !== "string" ||
    payload.sub.length < 1 ||
    payload.sub.length > MAX_USER_SUBJECT_LENGTH
  ) {
    throw new Error("Neon access token has an invalid subject.");
  }

  return { userSubject: payload.sub };
}

/**
 * Authenticates a Neon Managed Better Auth bearer token and binds it to one
 * active application tenant membership. principalId includes tenant scope so
 * the same user cannot reuse a session after switching organizations.
 */
export interface NeonManagedAuthOptions {
  /** Test seam for a local JWKS. Production uses NEON_AUTH_JWKS_URL. */
  jwks?: JWTVerifyGetKey;
  /** Test seam for the expected Neon Auth issuer and audience. */
  issuer?: string;
  audience?: string;
  /** Skip workspace selection for tenant-level APIs such as workspace listing. */
  workspaceSelection?: "enforce" | "skip";
  /** Test seam for explicit tenant membership lookup. */
  resolveMembership?: (
    tenantId: string,
    userSubject: string,
  ) => Promise<ActiveTenantMembership | null>;
  /** Test seam for automatic single-tenant selection and first-tenant creation. */
  resolveDefaultMembership?: (
    userSubject: string,
  ) => Promise<ActiveTenantMembership | null>;
  /** Test seam for checking the selected workspace under the resolved tenant. */
  resolveWorkspace?: (
    tenantId: string,
    workspaceId: string,
    userSubject: string,
  ) => Promise<ActiveWorkspaceAccess | null>;
  /** Test seam for automatic selection when exactly one active workspace exists. */
  resolveDefaultWorkspaces?: (
    tenantId: string,
    userSubject: string,
  ) => Promise<ActiveWorkspaceAccess[]>;
  /** Test seam for the user's reviewed AI Gateway model preference. */
  resolveModelPreference?: (userSubject: string) => Promise<AgentModelId>;
}

class TenantSelectionRequiredError extends Error {}
class WorkspaceSelectionRequiredError extends Error {}

async function resolveDefaultTenantMembership(
  userSubject: string,
): Promise<ActiveTenantMembership | null> {
  return withDatabaseTransaction(async (client) => {
    const memberships = await listActiveTenantMemberships(client, userSubject);
    if (memberships.length > 1) return null;
    if (memberships.length === 1) return memberships[0]!;

    const tenant = await createTenantForUser(client, {
      userSubject,
      requestKey: FIRST_PERSONAL_TENANT_REQUEST_KEY,
      name: FIRST_PERSONAL_TENANT_NAME,
    });
    return {
      tenantId: tenant.tenantId,
      userSubject,
      role: "owner",
    };
  });
}

/**
 * Verifies a Neon Managed Better Auth bearer token without selecting a tenant.
 * Tenant-level APIs use this identity, then resolve membership in the same
 * database transaction as their protected operation.
 */
export async function authenticateNeonUser(
  request: Request,
  jwksOverride?: JWTVerifyGetKey,
  issuerOverride?: string,
  audienceOverride?: string,
): Promise<{ userSubject: string } | null> {
  const token = readBearerToken(request);
  if (!token) return null;

  let jwks: JWTVerifyGetKey;
  try {
    jwks = jwksOverride ?? getJwks();
  } catch {
    throw new HttpError(503, {
      code: "authentication_unavailable",
      message: "Sign-in verification is temporarily unavailable. Try again shortly.",
    });
  }

  let issuer: string;
  try {
    issuer = issuerOverride ?? getAuthIssuer();
  } catch {
    throw new HttpError(503, {
      code: "authentication_unavailable",
      message: "Sign-in verification is temporarily unavailable. Try again shortly.",
    });
  }

  try {
    return await verifyNeonAccessToken(token, jwks, issuer, audienceOverride ?? issuer);
  } catch {
    throw new UnauthenticatedError({
      code: "invalid_bearer_token",
      message: "Your sign-in token is invalid or expired. Sign in again.",
    });
  }
}

export function neonManagedAuth(options: NeonManagedAuthOptions = {}): AuthFn<Request> {
  return async (request) => {
    const identity = await authenticateNeonUser(request, options.jwks, options.issuer, options.audience);
    if (!identity) return null;
    const userSubject = identity.userSubject;

    const selectedTenantId = request.headers.get(TENANT_HEADER)?.trim() ?? "";
    const selectedWorkspaceId = request.headers.get(WORKSPACE_HEADER)?.trim() ?? "";
    if (selectedTenantId && !isValidTenantId(selectedTenantId)) {
      throw new ForbiddenError({
        message: "The selected organization is invalid.",
      });
    }
    if (
      selectedWorkspaceId &&
      (!isValidTenantId(selectedWorkspaceId) || !selectedTenantId)
    ) {
      throw new ForbiddenError({
        message: "Select a valid organization before selecting a workspace.",
      });
    }

    let membership: ActiveTenantMembership | null;
    try {
      if (selectedTenantId) {
        membership = options.resolveMembership
          ? await options.resolveMembership(selectedTenantId, userSubject)
          : await withDatabaseTransaction((client) =>
              findActiveTenantMembership(client, selectedTenantId, userSubject),
            );
      } else {
        membership = options.resolveDefaultMembership
          ? await options.resolveDefaultMembership(userSubject)
          : await resolveDefaultTenantMembership(userSubject);
        if (!membership) {
          throw new TenantSelectionRequiredError();
        }
      }
    } catch (error) {
      if (error instanceof TenantSelectionRequiredError) {
        throw new HttpError(409, {
          code: "tenant_selection_required",
          message: "Choose one of your organizations before continuing.",
        });
      }
      if (
        error instanceof TenantProvisioningError &&
        (error.code === "not_authorized" || error.code === "tenant_not_active")
      ) {
        throw new ForbiddenError({
          message: "Your default organization is no longer available.",
        });
      }
      throw new HttpError(503, {
        code: "authorization_unavailable",
        message: "Organization access could not be verified. Try again shortly.",
      });
    }

    if (!membership) {
      throw new ForbiddenError({
        message: "You do not have access to this organization.",
      });
    }

    let workspaceId: string | undefined;
    let workspaceRepositoryUrl: string | undefined;
    if (options.workspaceSelection !== "skip") {
      if (selectedWorkspaceId) {
        let workspace: ActiveWorkspaceAccess | null;
        try {
          workspace = options.resolveWorkspace
            ? await options.resolveWorkspace(
                membership.tenantId,
                selectedWorkspaceId,
                userSubject,
              )
            : await withDatabaseTransaction((client) =>
                findWorkspaceAccess(
                  client,
                  membership!.tenantId,
                  selectedWorkspaceId,
                  userSubject,
                ),
              );
        } catch {
          throw new HttpError(503, {
            code: "authorization_unavailable",
            message: "Workspace access could not be verified. Try again shortly.",
          });
        }
        if (!workspace || workspace.status !== "active") {
          throw new ForbiddenError({
            message: "You do not have access to an active workspace in this organization.",
          });
        }
        workspaceId = workspace.workspaceId;
        workspaceRepositoryUrl = workspace.repositoryUrl;
      } else {
        let workspaces: ActiveWorkspaceAccess[];
        try {
          workspaces = options.resolveDefaultWorkspaces
            ? await options.resolveDefaultWorkspaces(membership.tenantId, userSubject)
            : await withDatabaseTransaction((client) =>
                listActiveWorkspaces(client, membership!.tenantId, userSubject),
              );
        } catch {
          throw new HttpError(503, {
            code: "authorization_unavailable",
            message: "Workspace access could not be verified. Try again shortly.",
          });
        }
        if (workspaces.length > 1) {
          throw new HttpError(409, {
            code: "workspace_selection_required",
            message: "Choose one of your workspaces before continuing.",
          });
        }
        if (workspaces.length === 1) {
          workspaceId = workspaces[0]!.workspaceId;
          workspaceRepositoryUrl = workspaces[0]!.repositoryUrl;
        }
      }
    }

    let modelId: AgentModelId = DEFAULT_AGENT_MODEL;
    try {
      modelId = options.resolveModelPreference
        ? await options.resolveModelPreference(userSubject)
        : await withDatabaseTransaction((client) =>
            getUserModelPreference(client, userSubject),
          );
    } catch {
      // Model choice is optional. Keep authenticated sessions available on the
      // reviewed default if the preference table or lookup is temporarily unavailable.
      modelId = DEFAULT_AGENT_MODEL;
    }

    return {
      authenticator: "neon-managed-better-auth",
      principalId: `${membership.tenantId}:${userSubject}`,
      principalType: "user",
      subject: userSubject,
      attributes: {
        tenantId: membership.tenantId,
        tenantRole: membership.role,
        userSubject,
        modelId,
        ...(workspaceId && workspaceRepositoryUrl
          ? { workspaceId, workspaceRepositoryUrl }
          : {}),
      },
    };
  };
}
