export interface MobileTenant {
  tenantId: string;
  name: string;
  role: "owner" | "admin" | "member" | "viewer";
}

export interface MobileWorkspace {
  tenantId: string;
  workspaceId: string;
  repositoryUrl: string;
  status: "active";
  role: string;
}

export interface MobileApiClientOptions {
  /** Absolute URL of the Engineering Director application server. */
  baseUrl: string;
  /** Resolve a current Neon JWT. The callback may refresh an expired token. */
  getAccessToken: () => Promise<string | null>;
  /** Inject fetch so native callers can use Expo's streaming-capable transport. */
  fetch: typeof fetch;
}

export class MobileApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "MobileApiError";
  }
}

function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The application server URL must be an absolute URL.");
  }

  const localDevelopmentHost =
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]";

  if (url.protocol !== "https:" && !(url.protocol === "http:" && localDevelopmentHost)) {
    throw new Error("The application server URL must use HTTPS outside local development.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("The application server URL must not contain credentials, a query, or a fragment.");
  }

  return url.toString().replace(/\/+$/, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTenant(value: unknown): MobileTenant {
  if (
    !isRecord(value) ||
    typeof value.tenantId !== "string" ||
    typeof value.name !== "string" ||
    !["owner", "admin", "member", "viewer"].includes(String(value.role))
  ) {
    throw new Error("The server returned an invalid organization record.");
  }
  return {
    tenantId: value.tenantId,
    name: value.name,
    role: value.role as MobileTenant["role"],
  };
}

function parseWorkspace(value: unknown): MobileWorkspace {
  if (
    !isRecord(value) ||
    typeof value.tenantId !== "string" ||
    typeof value.workspaceId !== "string" ||
    typeof value.repositoryUrl !== "string" ||
    value.status !== "active" ||
    typeof value.role !== "string"
  ) {
    throw new Error("The server returned an invalid workspace record.");
  }
  return {
    tenantId: value.tenantId,
    workspaceId: value.workspaceId,
    repositoryUrl: value.repositoryUrl,
    status: "active",
    role: value.role,
  };
}

export function createMobileApiClient(options: MobileApiClientOptions) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);

  async function getJson<T>(
    path: string,
    parse: (value: unknown) => T,
    headers?: Record<string, string>,
  ): Promise<T> {
    const token = await options.getAccessToken();
    if (!token || token.trim().length === 0) {
      throw new MobileApiError("Sign in is required.", 401, "unauthenticated");
    }

    const response = await options.fetch(`${baseUrl}${path}`, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
        ...headers,
      },
      redirect: "error",
    });

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new MobileApiError("The server returned an unreadable response.", response.status);
    }

    if (!response.ok) {
      const message = isRecord(body) && typeof body.error === "string"
        ? body.error
        : `The server returned HTTP ${response.status} without an error message.`;
      const code = isRecord(body) && typeof body.code === "string" ? body.code : undefined;
      throw new MobileApiError(message, response.status, code);
    }

    return parse(body);
  }

  function parseTenantList(value: unknown): MobileTenant[] {
    if (!isRecord(value) || !Array.isArray(value.tenants)) {
      throw new Error("The server returned an invalid organization list.");
    }
    return value.tenants.map(parseTenant);
  }

  async function bootstrapPersonalTenant(): Promise<MobileTenant[]> {
    const token = await options.getAccessToken();
    if (!token || token.trim().length === 0) {
      throw new MobileApiError("Sign in is required.", 401, "unauthenticated");
    }

    const response = await options.fetch(`${baseUrl}/api/tenants`, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
      },
      redirect: "error",
    });

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new MobileApiError("The server returned an unreadable response.", response.status);
    }
    if (!response.ok) {
      const message = isRecord(body) && typeof body.error === "string"
        ? body.error
        : `The server returned HTTP ${response.status} without an error message while initializing the personal organization.`;
      const code = isRecord(body) && typeof body.code === "string" ? body.code : undefined;
      throw new MobileApiError(message, response.status, code);
    }
    return parseTenantList(body);
  }

  return {
    /** Lists organizations, creating the idempotent first personal organization when needed. */
    async listTenants(): Promise<MobileTenant[]> {
      const tenants = await getJson("/api/tenants", parseTenantList);
      return tenants.length > 0 ? tenants : bootstrapPersonalTenant();
    },

    /** Lists active workspaces inside an organization the user belongs to. */
    listWorkspaces(tenantId: string): Promise<MobileWorkspace[]> {
      if (!tenantId.trim()) {
        throw new Error("Select an organization before loading workspaces.");
      }
      return getJson(
        "/api/workspaces",
        (value) => {
          if (!isRecord(value) || !Array.isArray(value.workspaces)) {
            throw new Error("The server returned an invalid workspace list.");
          }
          return value.workspaces.map(parseWorkspace);
        },
        { "x-engineering-director-tenant": tenantId },
      );
    },

    /** Archives a workspace without deleting its durable history or audit records. */
    async deleteWorkspace(tenantId: string, workspaceId: string): Promise<void> {
      if (!tenantId.trim() || !workspaceId.trim()) {
        throw new Error("Select an organization and workspace before deleting.");
      }
      const token = await options.getAccessToken();
      if (!token || token.trim().length === 0) {
        throw new MobileApiError("Sign in is required.", 401, "unauthenticated");
      }
      const response = await options.fetch(`${baseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}`, {
        method: "DELETE",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          "x-engineering-director-tenant": tenantId,
        },
        redirect: "error",
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new MobileApiError("The server returned an unreadable response.", response.status);
      }
      if (!response.ok) {
        const message = isRecord(body) && typeof body.error === "string"
          ? body.error
          : `The server returned HTTP ${response.status} while deleting the workspace.`;
        const code = isRecord(body) && typeof body.code === "string" ? body.code : undefined;
        throw new MobileApiError(message, response.status, code);
      }
      if (!isRecord(body) || body.workspaceId !== workspaceId || body.status !== "archived") {
        throw new Error("The server returned an invalid workspace deletion response.");
      }
    },

    /** Creates an active workspace for a validated GitHub repository. */
    async createWorkspace(
      tenantId: string,
      repository: string,
      idempotencyKey: string,
    ): Promise<MobileWorkspace> {
      if (!tenantId.trim()) {
        throw new Error("Select an organization before creating a workspace.");
      }
      const token = await options.getAccessToken();
      if (!token || token.trim().length === 0) {
        throw new MobileApiError("Sign in is required.", 401, "unauthenticated");
      }
      const response = await options.fetch(`${baseUrl}/api/workspaces`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "x-engineering-director-tenant": tenantId,
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({ repository }),
        redirect: "error",
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new MobileApiError("The server returned an unreadable response.", response.status);
      }
      if (!response.ok) {
        const message = isRecord(body) && typeof body.error === "string"
          ? body.error
          : "The workspace could not be created.";
        const code = isRecord(body) && typeof body.code === "string" ? body.code : undefined;
        throw new MobileApiError(message, response.status, code);
      }
      if (!isRecord(body) || !("workspace" in body)) {
        throw new Error("The server returned an invalid workspace response.");
      }
      return parseWorkspace(body.workspace);
    },
  };
}
