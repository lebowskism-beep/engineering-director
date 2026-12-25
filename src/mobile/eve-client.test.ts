import { describe, expect, it, vi } from "vitest";
import {
  createEngineeringDirectorMobileClient,
  type EngineeringDirectorMobileClientOptions,
} from "./eve-client.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";

function createFetch() {
  const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    calls.push({ input, init });
    return Response.json({
      ok: true,
      status: "ready",
      workflowId: "engineering-director-test",
    });
  });
  return { fetch, calls };
}

function createOptions(
  overrides: Partial<EngineeringDirectorMobileClientOptions> = {},
): EngineeringDirectorMobileClientOptions {
  const transport = createFetch();
  return {
    baseUrl: "https://agent.example.test",
    getAccessToken: async () => "test-access-token",
    getScope: async () => ({ tenantId, workspaceId }),
    fetch: transport.fetch,
    ...overrides,
  };
}

describe("Engineering Director mobile Eve transport", () => {
  it("uses the injected fetch and sends a fresh bearer token and tenant scope", async () => {
    const transport = createFetch();
    const tokens = ["first-short-lived-token", "second-short-lived-token"];
    const getAccessToken = vi.fn(async () => tokens.shift() ?? null);
    const client = createEngineeringDirectorMobileClient({
      ...createOptions({ fetch: transport.fetch, getAccessToken }),
    });

    await client.health();
    await client.health();

    expect(transport.calls).toHaveLength(2);
    expect(getAccessToken).toHaveBeenCalledTimes(2);

    const firstHeaders = new Headers(transport.calls[0]?.init?.headers);
    const secondHeaders = new Headers(transport.calls[1]?.init?.headers);
    expect(firstHeaders.get("authorization")).toBe("Bearer first-short-lived-token");
    expect(secondHeaders.get("authorization")).toBe("Bearer second-short-lived-token");
    expect(firstHeaders.get("x-engineering-director-tenant")).toBe(tenantId);
    expect(firstHeaders.get("x-engineering-director-workspace")).toBe(workspaceId);
    expect(new URL(String(transport.calls[0]?.input)).pathname).toBe("/eve/v1/health");
  });

  it("uses the injected streaming fetch and fresh bearer token for session events", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      new Response("", {
        status: 200,
        headers: {
          "content-type": "application/x-ndjson; charset=utf-8",
          "x-eve-stream-version": "27",
          "x-eve-stream-tail-index": "-1",
        },
      }),
    );
    const getAccessToken = vi.fn(async () => "stream-access-token");
    const client = createEngineeringDirectorMobileClient(
      createOptions({ fetch, getAccessToken }),
    );
    const session = client.sessions.attach("wrun_mobile_stream_test");
    const events = [];
    for await (const event of session.stream({ follow: false })) {
      events.push(event);
    }

    expect(events).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, init] = fetch.mock.calls[0]!;
    expect(new URL(String(input)).pathname).toBe(
      "/eve/v1/session/wrun_mobile_stream_test/stream",
    );
    expect(new URL(String(input)).searchParams.get("includeTailIndex")).toBe("1");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer stream-access-token",
    );
  });

  it("does not make a request when no authenticated token is available", async () => {
    const transport = createFetch();
    const client = createEngineeringDirectorMobileClient(
      createOptions({ fetch: transport.fetch, getAccessToken: async () => null }),
    );

    await expect(client.health()).rejects.toThrow("Sign in is required");
    expect(transport.fetch).not.toHaveBeenCalled();
  });

  it("rejects workspace scope without a tenant", async () => {
    const transport = createFetch();
    const client = createEngineeringDirectorMobileClient(
      createOptions({
        fetch: transport.fetch,
        getScope: async () => ({ workspaceId }),
      }),
    );

    await expect(client.health()).rejects.toThrow("A tenant must be selected");
    expect(transport.fetch).not.toHaveBeenCalled();
  });

  it("requires HTTPS except for local development hosts", () => {
    const transport = createFetch();
    expect(() =>
      createEngineeringDirectorMobileClient(
        createOptions({ baseUrl: "http://agent.example.test", fetch: transport.fetch }),
      ),
    ).toThrow("must use HTTPS");

    expect(() =>
      createEngineeringDirectorMobileClient(
        createOptions({ baseUrl: "http://localhost:3000", fetch: transport.fetch }),
      ),
    ).not.toThrow();
  });

  it("rejects URLs that contain credentials, query parameters, or fragments", () => {
    const transport = createFetch();
    for (const baseUrl of [
      "https://user:password@agent.example.test",
      "https://agent.example.test?token=secret",
      "https://agent.example.test#fragment",
    ]) {
      expect(() =>
        createEngineeringDirectorMobileClient(
          createOptions({ baseUrl, fetch: transport.fetch }),
        ),
      ).toThrow("must not contain credentials");
    }
  });
});
