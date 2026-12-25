import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
    DELETE: vi.fn(),
    PATCH: vi.fn(),
  },
  getNeonAuth: vi.fn(),
}));

vi.mock("../../../../lib/auth/server", () => ({
  getNeonAuth: mocks.getNeonAuth,
}));

import { DELETE, GET, PATCH, POST, PUT } from "./route";

const routeContext = {} as Parameters<typeof GET>[1];

describe("Neon Managed Auth route cache policy and diagnostics", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getNeonAuth.mockReturnValue({ handler: () => mocks.handlers });
    for (const handler of Object.values(mocks.handlers)) {
      handler.mockImplementation(async () => new Response("auth response", {
        headers: { "Set-Cookie": "session=test; HttpOnly; Secure; SameSite=Lax" },
      }));
    }
  });

  it("preserves redirect headers while applying a mutable cache policy", async () => {
    mocks.handlers.GET.mockResolvedValueOnce(
      Response.redirect("https://example.test/auth/callback", 302),
    );
    const response = await GET(new Request("https://example.test/api/auth/sign-in"), routeContext);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://example.test/auth/callback");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    ["GET", GET],
    ["POST", POST],
    ["PUT", PUT],
    ["DELETE", DELETE],
    ["PATCH", PATCH],
  ] as const)("marks %s auth responses as non-cacheable without stripping cookies", async (method, route) => {
    const request = new Request("https://example.test/api/auth/session", {
      method,
    });
    const response = await route(request, routeContext);

    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(response.headers.get("set-cookie")).toContain("session=test");
    expect(await response.text()).toBe("auth response");
    expect(mocks.handlers[method]).toHaveBeenCalledOnce();
  });

  it("logs status and route metadata for provider errors without logging request secrets", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const privateEmail = "private@example.test";
    const privatePassword = "never-log-this-password";
    mocks.handlers.POST.mockResolvedValueOnce(new Response(
      JSON.stringify({ code: "PROVIDER_UNAVAILABLE", message: "provider diagnostic detail" }),
      { status: 503, headers: { "content-type": "application/json" } },
    ));

    const response = await POST(new Request("https://example.test/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: privateEmail, password: privatePassword }),
    }), routeContext);

    expect(response.status).toBe(503);
    expect(warn).toHaveBeenCalledWith(
      "[auth-route] auth provider returned non-success response",
      {
        method: "POST",
        path: "/api/auth/sign-in/email",
        status: 503,
        providerCode: "PROVIDER_UNAVAILABLE",
      },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(privateEmail);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(privatePassword);
    warn.mockRestore();
  });
});
