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

vi.mock("../../../../lib/auth-server", () => ({
  getNeonAuth: mocks.getNeonAuth,
}));

import { DELETE, GET, PATCH, POST, PUT } from "./route";

const routeContext = {} as Parameters<typeof GET>[1];

describe("self-hosted Neon auth route cache policy", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getNeonAuth.mockReturnValue({ handler: () => mocks.handlers });
    for (const handler of Object.values(mocks.handlers)) {
      handler.mockImplementation(async () => new Response("auth response", {
        headers: { "Set-Cookie": "session=test; HttpOnly; Secure; SameSite=Lax" },
      }));
    }
  });

  it.each([
    ["GET", GET],
    ["POST", POST],
    ["PUT", PUT],
    ["DELETE", DELETE],
    ["PATCH", PATCH],
  ] as const)("marks %s auth responses as non-cacheable without stripping cookies", async (method, route) => {
    const response = await route(new Request("https://example.test/api/auth/session", { method }), routeContext);

    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(response.headers.get("set-cookie")).toContain("session=test");
    expect(await response.text()).toBe("auth response");
    expect(mocks.handlers[method]).toHaveBeenCalledOnce();
  });
});
