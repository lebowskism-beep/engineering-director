import { Client } from "eve/client";

export interface MobileTenantScope {
  tenantId?: string;
  workspaceId?: string;
}

export interface EngineeringDirectorMobileClientOptions {
  /** Absolute URL where the Eve HTTP routes are mounted. */
  baseUrl: string;
  /** Return the current short-lived Neon Managed Better Auth JWT. */
  getAccessToken: () => Promise<string | null>;
  /** Resolve the currently selected tenant and optional workspace. */
  getScope: () => Promise<MobileTenantScope>;
  /** Inject Expo's streaming fetch implementation on native platforms. */
  fetch: typeof fetch;
}

const TENANT_HEADER = "x-engineering-director-tenant";
const WORKSPACE_HEADER = "x-engineering-director-workspace";

function normalizeAgentBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The agent server URL must be an absolute URL.");
  }

  const localDevelopmentHost =
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]";

  if (url.protocol !== "https:" && !(url.protocol === "http:" && localDevelopmentHost)) {
    throw new Error("The agent server URL must use HTTPS outside local development.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("The agent server URL must not contain credentials, a query, or a fragment.");
  }

  return url.toString().replace(/\/+$/, "");
}

/**
 * Creates the supported Eve HTTP client for Engineering Director's native
 * client. The caller owns secure auth/session storage and supplies a fresh
 * JWT for each request. The server remains authoritative for JWT verification,
 * tenant membership, and workspace authorization.
 *
 * Native callers must inject Expo's streaming fetch. React Native's default
 * XMLHttpRequest-backed fetch does not provide the response body stream Eve
 * needs for incremental events.
 */
export function createEngineeringDirectorMobileClient(
  options: EngineeringDirectorMobileClientOptions,
): Client {
  const baseUrl = normalizeAgentBaseUrl(options.baseUrl);

  return new Client({
    baseUrl,
    auth: {
      bearer: async () => {
        const token = await options.getAccessToken();
        if (!token || token.trim().length === 0) {
          throw new Error("Sign in is required before connecting to the agent.");
        }
        return token;
      },
    },
    headers: async () => {
      const scope = await options.getScope();
      if (scope.workspaceId && !scope.tenantId) {
        throw new Error("A tenant must be selected before a workspace.");
      }

      return {
        ...(scope.tenantId ? { [TENANT_HEADER]: scope.tenantId } : {}),
        ...(scope.workspaceId ? { [WORKSPACE_HEADER]: scope.workspaceId } : {}),
      };
    },
    fetch: options.fetch,
    redirect: "error",
  });
}
