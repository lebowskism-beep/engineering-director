import {
  createRemoteJWKSet,
  decodeProtectedHeader,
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
  listActiveWorkspaces,
  type ActiveWorkspaceAccess,
} from "../db/workspaces.js";
import { withDatabaseTransactionContext } from "../db/transaction.js";
import { withAuthenticatedTenantTransaction } from "../db/tenant-transaction.js";
import { withAuthenticatedWorkspaceTransaction } from "../db/workspace-transaction.js";
import { getUserModelPreference } from "../db/model-preferences.js";
import { isFreeAgentModel, type AgentModelId } from "../ai/model-catalog.js";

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

function getAuthBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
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
  return url.href.replace(/\/+$/, "");
}

export interface NeonOAuthVerificationConfig {
  issuer: string;
  resource: string;
  clientIds: readonly string[];
}

function getOAuthVerificationConfig(
  env: NodeJS.ProcessEnv = process.env,
): NeonOAuthVerificationConfig {
  const issuer = getAuthBaseUrl(env);
  const resourceValue = env.NEON_AUTH_OAUTH_RESOURCE;
  const configuredClientIds =
    env.NEON_AUTH_OAUTH_CLIENT_IDS ?? env.NEON_AUTH_OAUTH_CLIENT_ID ?? "";

  let resourceUrl: URL;
  try {
    if (!resourceValue) throw new Error("missing resource");
    resourceUrl = new URL(resourceValue);
  } catch {
    throw new Error("Neon OAuth protected-resource URL is not configured or is invalid.");
  }
  if (
    resourceUrl.protocol !== "https:" ||
    resourceUrl.username ||
    resourceUrl.password ||
    resourceUrl.search ||
    resourceUrl.hash ||
    resourceUrl.origin === new URL(issuer).origin
  ) {
    throw new Error("Neon OAuth protected-resource URL must be a distinct, clean HTTPS URL.");
  }

  const clientIds = configuredClientIds
    .split(",")
    .map((clientId) => clientId.trim())
    .filter(Boolean);
  if (clientIds.length === 0) {
    throw new Error("No approved Neon OAuth client IDs are configured.");
  }

  return { issuer, resource: resourceUrl.href.replace(/\/+$/, ""), clientIds };
}


/** True only for OAuth clients explicitly approved by server configuration. */
export function isApprovedNeonOAuthClientId(
  clientId: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (typeof clientId !== "string" || clientId.length < 1 || clientId.length > 255) return false;
  try {
    return getOAuthVerificationConfig(env).clientIds.includes(clientId);
  } catch {
    return false;
  }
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
  // Neon Managed Better Auth sets both iss and aud to the auth URL's
  // origin, not the full /<database>/auth path.
  return url.origin;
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
  const header = decodeProtectedHeader(token);
  if (header.typ === "at+jwt") {
    throw new Error("OAuth resource access tokens require the OAuth token verifier.");
  }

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

export async function verifyNeonOAuthAccessToken(
  token: string,
  jwks: JWTVerifyGetKey,
  config: NeonOAuthVerificationConfig,
): Promise<{ userSubject: string; clientId: string; scopes: string[] }> {
  const header = decodeProtectedHeader(token);
  if (header.typ !== "at+jwt" || header.alg !== "EdDSA") {
    throw new Error("Neon OAuth access token must use typ at+jwt and EdDSA.");
  }

  const { payload } = await jwtVerify(token, jwks, {
    algorithms: ["EdDSA"],
    issuer: config.issuer,
    audience: config.resource,
    requiredClaims: ["iss", "aud", "sub", "exp", "iat", "jti", "client_id"],
  });

  if (
    typeof payload.sub !== "string" ||
    payload.sub.length < 1 ||
    payload.sub.length > MAX_USER_SUBJECT_LENGTH
  ) {
    throw new Error("Neon OAuth access token has an invalid subject.");
  }

  if (
    typeof payload.client_id !== "string" ||
    !config.clientIds.includes(payload.client_id)
  ) {
    throw new Error("Neon OAuth access token was issued to an unapproved client.");
  }

  const scopes = typeof payload.scope === "string"
    ? payload.scope.split(" ").filter(Boolean)
    : [];

  return {
    userSubject: payload.sub,
    clientId: payload.client_id,
    scopes,
  };
}

/**
 * Authenticates a Neon Managed Better Auth bearer token and binds it to one
 * active application tenant membership. principalId includes tenant scope so
 * the same user cannot reuse a session after switching organizations.
 */
export interface NeonManagedAuthOptions {
  /** Test seam for a local JWKS. Production uses NEON_AUTH_JWKS_URL. */
  jwks?: JWTVerifyGetKey;
  /** Test seam for the expected Neon Auth session issuer and audience. */
  issuer?: string;
  audience?: string;
  /** Test seam for the separate Neon OAuth resource-token profile. */
  oauth?: NeonOAuthVerificationConfig;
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
  resolveModelPreference?: (userSubject: string) => Promise<AgentModelId | null>;
}

class TenantSelectionRequiredError extends Error {}
class WorkspaceSelectionRequiredError extends Error {}

async function resolveDefaultTenantMembership(
  userSubject: string,
): Promise<ActiveTenantMembership | null> {
  return withDatabaseTransactionContext({ kind: "bootstrap", userSubject }, async (client) => {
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
export interface AuthenticatedNeonIdentity {
  userSubject: string;
  /** Present only for a verified OAuth access token, never for a session JWT. */
  oauthClientId?: string;
  /** Exact scopes signed into the verified OAuth access token. */
  oauthScopes?: string[];
}

export async function authenticateNeonUser(
  request: Request,
  jwksOverride?: JWTVerifyGetKey,
  issuerOverride?: string,
  audienceOverride?: string,
  oauthConfigOverride?: NeonOAuthVerificationConfig,
): Promise<AuthenticatedNeonIdentity | null> {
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

  let tokenType: string | undefined;
  try {
    tokenType = decodeProtectedHeader(token).typ;
  } catch {
    throw new UnauthenticatedError({
      code: "invalid_bearer_token",
      message: "Your sign-in token is invalid or expired. Sign in again.",
    });
  }

  if (tokenType === "at+jwt") {
    let oauthConfig: NeonOAuthVerificationConfig;
    try {
      oauthConfig = oauthConfigOverride ?? getOAuthVerificationConfig();
    } catch {
      throw new HttpError(503, {
        code: "authentication_unavailable",
        message: "OAuth access-token verification is not configured. Try again shortly.",
      });
    }

    try {
      const identity = await verifyNeonOAuthAccessToken(token, jwks, oauthConfig);
      return {
        userSubject: identity.userSubject,
        oauthClientId: identity.clientId,
        oauthScopes: identity.scopes,
      };
    } catch {
      throw new UnauthenticatedError({
        code: "invalid_bearer_token",
        message: "Your sign-in token is invalid or expired. Sign in again.",
      });
    }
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
    const identity = await authenticateNeonUser(
      request,
      options.jwks,
      options.issuer,
      options.audience,
      options.oauth,
    );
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
          : await withDatabaseTransactionContext(
              { kind: "subject", userSubject },
              (client) => findActiveTenantMembership(client, selectedTenantId, userSubject),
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
            : await withAuthenticatedWorkspaceTransaction(
                { userSubject, tenantId: membership.tenantId, workspaceId: selectedWorkspaceId },
                async (_client, access) => access,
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
      } else {
        let workspaces: ActiveWorkspaceAccess[];
        try {
          workspaces = options.resolveDefaultWorkspaces
            ? await options.resolveDefaultWorkspaces(membership.tenantId, userSubject)
            : await withAuthenticatedTenantTransaction(
                { userSubject, tenantId: membership.tenantId },
                (client) => listActiveWorkspaces(client, membership!.tenantId, userSubject),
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
        }
      }
    }

    let modelId: AgentModelId | undefined;
    try {
      const savedModelId = options.resolveModelPreference
        ? await options.resolveModelPreference(userSubject)
        : await withDatabaseTransactionContext(
            { kind: "subject", userSubject },
            (client) => getUserModelPreference(client, userSubject),
          );
      // Legacy paid or unsupported preferences never become an implicit default.
      if (isFreeAgentModel(savedModelId)) modelId = savedModelId;
    } catch {
      // Model choice is optional. Authentication remains available without a model preference.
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
        ...(identity.oauthClientId ? { oauthClientId: identity.oauthClientId } : {}),
        ...(identity.oauthScopes ? { oauthScopes: identity.oauthScopes } : {}),
        ...(modelId ? { modelId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      },
    };
  };
}
