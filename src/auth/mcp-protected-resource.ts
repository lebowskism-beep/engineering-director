export class McpProtectedResourceConfigurationError extends Error {
  constructor() {
    super("The MCP protected-resource metadata configuration is invalid.");
    this.name = "McpProtectedResourceConfigurationError";
  }
}

function cleanHttpsUrl(value: string | undefined): URL {
  if (!value) throw new McpProtectedResourceConfigurationError();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpProtectedResourceConfigurationError();
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) throw new McpProtectedResourceConfigurationError();
  return url;
}

export interface McpProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
}

/** Builds RFC 9728 metadata for the one canonical Apprentice MCP resource. */
export function getMcpProtectedResourceMetadata(
  requestUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): McpProtectedResourceMetadata {
  const resource = cleanHttpsUrl(env.NEON_AUTH_OAUTH_RESOURCE);
  const authorizationServer = cleanHttpsUrl(env.NEON_AUTH_BASE_URL);
  let request: URL;
  try {
    request = new URL(requestUrl);
  } catch {
    throw new McpProtectedResourceConfigurationError();
  }
  const resourcePath = resource.pathname.endsWith("/")
    ? resource.pathname.slice(0, -1)
    : resource.pathname;
  const resourceUri = resource.origin + resourcePath;
  const authorizationServerUri = authorizationServer.href.endsWith("/")
    ? authorizationServer.href.slice(0, -1)
    : authorizationServer.href;
  if (
    resourcePath !== "/api/mcp" ||
    request.origin !== resource.origin
  ) throw new McpProtectedResourceConfigurationError();

  return {
    resource: resourceUri,
    authorization_servers: [authorizationServerUri],
  };
}
