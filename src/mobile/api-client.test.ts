import { describe, expect, it, vi } from "vitest";
import { createMobileApiClient, MobileApiError } from "./api-client.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Engineering Director mobile API client", () => {
  it("lists organizations with a fresh bearer token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({
        tenants: [{ tenantId: "tenant-1", name: "Personal workspace", role: "owner" }],
      }),
    );
    const getAccessToken = vi.fn(async () => "short-lived-jwt");
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken,
      fetch,
    });

    await expect(client.listTenants()).resolves.toEqual([
      { tenantId: "tenant-1", name: "Personal workspace", role: "owner" },
    ]);

    expect(getAccessToken).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.example.test/api/tenants");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer short-lived-jwt");
    expect(init?.method).toBe("GET");
  });

  it("bootstraps the first personal organization when the account has no memberships", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse({ tenants: [] }))
      .mockResolvedValueOnce(jsonResponse({
        tenants: [{ tenantId: "tenant-new", name: "Personal workspace", role: "owner" }],
      }));
    const getAccessToken = vi.fn(async () => "fresh-jwt");
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken,
      fetch,
    });

    await expect(client.listTenants()).resolves.toEqual([
      { tenantId: "tenant-new", name: "Personal workspace", role: "owner" },
    ]);

    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[1]!;
    expect(url).toBe("https://api.example.test/api/tenants");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fresh-jwt");
    expect(new Headers(init?.headers).get("origin")).toBeNull();
    expect(init?.body).toBeUndefined();
  });

  it("does not issue a bootstrap write when memberships already exist", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({
        tenants: [{ tenantId: "tenant-existing", name: "Existing team", role: "member" }],
      }),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken: async () => "jwt",
      fetch,
    });

    await expect(client.listTenants()).resolves.toHaveLength(1);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("scopes workspace listing to the selected organization", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({
        workspaces: [{
          tenantId: "tenant-1",
          workspaceId: "workspace-1",
          repositoryUrl: "https://github.com/acme/project",
          status: "active",
          role: "owner",
        }],
      }),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken: async () => "jwt",
      fetch,
    });

    await expect(client.listWorkspaces("tenant-1")).resolves.toHaveLength(1);
    const [, init] = fetch.mock.calls[0]!;
    expect(new Headers(init?.headers).get("x-engineering-director-tenant")).toBe("tenant-1");
  });

  it("fails closed without an access token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken: async () => null,
      fetch,
    });

    await expect(client.listTenants()).rejects.toMatchObject({
      name: "MobileApiError",
      status: 401,
      code: "unauthenticated",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves server authorization errors without exposing token data", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({ error: "Choose an organization.", code: "tenant_selection_required" }, 409),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken: async () => "jwt",
      fetch,
    });

    await expect(client.listWorkspaces("tenant-1")).rejects.toMatchObject({
      name: "MobileApiError",
      message: "Choose an organization.",
      status: 409,
      code: "tenant_selection_required",
    });
  });

  it("includes the HTTP status when an API error response has no error field", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({ message: "Request failed" }, 503),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken: async () => "jwt",
      fetch,
    });

    await expect(client.listTenants()).rejects.toMatchObject({
      name: "MobileApiError",
      message: "The server returned HTTP 503 without an error message.",
      status: 503,
    });
  });

  it("includes the HTTP status when personal organization bootstrap fails without an error field", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse({ tenants: [] }))
      .mockResolvedValueOnce(jsonResponse({ message: "Request failed" }, 503));
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken: async () => "jwt",
      fetch,
    });

    await expect(client.listTenants()).rejects.toMatchObject({
      name: "MobileApiError",
      message: "The server returned HTTP 503 without an error message while initializing the personal organization.",
      status: 503,
    });
  });

  it("rejects malformed server records", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({ tenants: [{ tenantId: "tenant-1", name: "Invalid", role: "superuser" }] }),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken: async () => "jwt",
      fetch,
    });

    await expect(client.listTenants()).rejects.toThrow("invalid organization record");
  });

  it("archives a workspace using a tenant-scoped bearer DELETE request", async () => {
    const workspaceId = "20000000-0000-4000-8000-000000000002";
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({ workspaceId, status: "archived" }),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken: async () => "fresh-jwt",
      fetch,
    });

    await expect(client.deleteWorkspace("tenant-1", workspaceId)).resolves.toBeUndefined();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`https://api.example.test/api/workspaces/${workspaceId}`);
    expect(init?.method).toBe("DELETE");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fresh-jwt");
    expect(new Headers(init?.headers).get("x-engineering-director-tenant")).toBe("tenant-1");
  });

  it("surfaces workspace deletion conflicts without hiding the server reason", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({ error: "This workspace has an active operation.", code: "workspace_busy" }, 409),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api.example.test",
      getAccessToken: async () => "jwt",
      fetch,
    });

    await expect(client.deleteWorkspace("tenant-1", "workspace-1")).rejects.toMatchObject({
      name: "MobileApiError",
      message: "This workspace has an active operation.",
      status: 409,
      code: "workspace_busy",
    });
  });

  it("requires HTTPS outside local development", () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const options = { getAccessToken: async () => "jwt", fetch };
    expect(() => createMobileApiClient({ ...options, baseUrl: "http://api.example.test" }))
      .toThrow("must use HTTPS");
    expect(() => createMobileApiClient({ ...options, baseUrl: "http://localhost:3000" }))
      .not.toThrow();
  });
});
