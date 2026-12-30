import type { SessionContext } from "eve/context";

/**
 * Narrow OAuth scopes for external-agent tools. These are deliberately
 * distinct from generic OpenID scopes and from user/tenant membership roles.
 */
export const APPRENTICE_OAUTH_TOOL_SCOPES = {
  projectRead: "apprentice:project.read",
  taskRead: "apprentice:task.read",
  patchSubmit: "apprentice:patch.submit",
  artifactRead: "apprentice:artifact.read",
  projectControl: "apprentice:project.control",
} as const;

export type ApprenticeOAuthToolScope =
  (typeof APPRENTICE_OAUTH_TOOL_SCOPES)[keyof typeof APPRENTICE_OAUTH_TOOL_SCOPES];

export class OAuthToolScopeError extends Error {
  constructor(
    readonly code: "oauth_client_required" | "oauth_scope_missing",
    message: string,
  ) {
    super(message);
    this.name = "OAuthToolScopeError";
  }
}

export interface OAuthToolPrincipal {
  clientId: string;
  scopes: readonly string[];
}

/**
 * Enforce scopes from the verified token identity carried by Neon auth.
 * Browser/session JWTs intentionally have no OAuth metadata and cannot call
 * external-agent tools through this guard.
 */
export function requireOAuthToolScopes(
  ctx: SessionContext,
  required: ApprenticeOAuthToolScope | readonly ApprenticeOAuthToolScope[],
): OAuthToolPrincipal {
  const attributes = ctx.session.auth.current?.attributes;
  const clientId = attributes?.oauthClientId;
  const scopes = attributes?.oauthScopes;
  if (typeof clientId !== "string" || clientId.length < 1 || clientId.length > 255 ||
      !Array.isArray(scopes) || scopes.some((scope) => typeof scope !== "string")) {
    throw new OAuthToolScopeError(
      "oauth_client_required",
      "A verified OAuth client token is required for this external-agent operation.",
    );
  }

  const requiredScopes = typeof required === "string" ? [required] : [...required];
  if (requiredScopes.length === 0 || requiredScopes.some((scope) => !scopes.includes(scope))) {
    throw new OAuthToolScopeError(
      "oauth_scope_missing",
      "The connected OAuth client has not been granted every required Apprentice permission.",
    );
  }

  return { clientId, scopes: [...scopes] };
}

/**
 * Apply OAuth scopes when a verified OAuth client is present, while keeping
 * first-party browser/session authentication on its existing authorization path.
 * The identity fields are populated only by authenticateNeonUser after JWT verification.
 */
export function requireOAuthToolScopesIfExternalClient(
  ctx: SessionContext,
  required: ApprenticeOAuthToolScope | readonly ApprenticeOAuthToolScope[],
): OAuthToolPrincipal | null {
  const attributes = ctx.session.auth.current?.attributes;
  if (attributes?.oauthClientId === undefined) return null;
  return requireOAuthToolScopes(ctx, required);
}
