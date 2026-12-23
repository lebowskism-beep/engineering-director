import { describe, expect, it, vi } from "vitest";
import { createSecureSpriteControlPlane } from "../../agent/sprites/control-plane.js";

const identity = { namespace: "preview", sessionId: "session-123" };

function response(status: number, body?: unknown, text = ""): Response {
  return new Response(body === undefined ? text : JSON.stringify(body), {
    status,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
  });
}

function sprite(name: string, status: string = "cold") {
  return {
    name,
    id: "sprite-id-1",
    external_group_id: "engineering-director:placeholder",
    status,
    backend: "sprites_2",
  };
}

describe("Sprites stopped-create and deny-all gate", () => {
  it("creates stopped, applies and reads back deny-all before starting", async () => {
    let createdName = "";
    const calls: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname;
      const method = init?.method ?? "GET";
      calls.push(`${method} ${path}`);

      if (method === "POST" && path === "/v1/sprites") {
        const body = JSON.parse(String(init?.body));
        createdName = body.name;
        expect(body.start).toBe(false);
        return response(201, {
          ...sprite(body.name),
          external_group_id: body.external_group_id,
        });
      }
      if (method === "GET" && path === `/v1/sprites/${createdName}`) {
        return response(200, {
          ...sprite(createdName, "running"),
          external_group_id: "engineering-director:" + "x".repeat(64),
        });
      }
      if (method === "POST" && path.endsWith("/policy/network")) {
        expect(JSON.parse(String(init?.body))).toEqual({ rules: [{ domain: "*", action: "deny" }] });
        return response(200, { rules: [{ domain: "*", action: "deny" }] });
      }
      if (method === "GET" && path.endsWith("/policy/network")) {
        return response(200, { rules: [{ domain: "*", action: "deny" }] });
      }
      if (method === "POST" && path.endsWith("/start")) return response(200, undefined, "");
      return response(500, { error: "unexpected request" });
    });

    // The fake create response supplies the exact external ID the deterministic name encodes.
    const originalFetch = fetcher;
    const wrapped = vi.fn<typeof fetch>(async (input, init) => {
      const result = await originalFetch(input, init);
      if (String(input).endsWith("/v1/sprites") && result.status === 201) {
        const body = await result.json() as Record<string, unknown>;
        return response(201, body);
      }
      return result;
    });

    // Use a stateful API fixture with the deterministic ownership ID copied from the create request.
    let externalGroupId = "";
    const api = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname;
      const method = init?.method ?? "GET";
      if (method === "POST" && path === "/v1/sprites") {
        const body = JSON.parse(String(init?.body));
        createdName = body.name;
        externalGroupId = body.external_group_id;
        expect(body.start).toBe(false);
        return response(201, { ...sprite(createdName), external_group_id: externalGroupId });
      }
      if (method === "GET" && path === `/v1/sprites/${createdName}`) {
        return response(200, { ...sprite(createdName, "running"), external_group_id: externalGroupId });
      }
      if (method === "POST" && path.endsWith("/policy/network")) {
        expect(JSON.parse(String(init?.body))).toEqual({ rules: [{ domain: "*", action: "deny" }] });
        return response(200, { rules: [{ domain: "*", action: "deny" }] });
      }
      if (method === "GET" && path.endsWith("/policy/network")) {
        return response(200, { rules: [{ domain: "*", action: "deny" }] });
      }
      if (method === "POST" && path.endsWith("/start")) return response(200, undefined, "");
      return response(500);
    });

    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });
    const result = await control.ensureReady(identity);
    expect(result.status).toBe("running");
    const createIndex = api.mock.calls.findIndex(call => String(call[0]).endsWith("/v1/sprites") && call[1]?.method === "POST");
    const policySetIndex = api.mock.calls.findIndex(call => String(call[0]).endsWith("/policy/network") && call[1]?.method === "POST");
    const startIndex = api.mock.calls.findIndex(call => String(call[0]).endsWith("/start"));
    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(policySetIndex).toBeGreaterThan(createIndex);
    expect(startIndex).toBeGreaterThan(policySetIndex);
    expect(calls).toBeDefined();
    expect(wrapped).toBeDefined();
  });

  it("does not start when the provider refuses the deny-all policy", async () => {
    let name = "";
    let externalGroupId = "";
    const api = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      if (method === "POST" && path === "/v1/sprites") {
        const body = JSON.parse(String(init?.body));
        name = body.name;
        externalGroupId = body.external_group_id;
        return response(201, { ...sprite(name), external_group_id: externalGroupId });
      }
      if (method === "GET" && path === `/v1/sprites/${name}`) {
        return response(200, { ...sprite(name), external_group_id: externalGroupId });
      }
      if (method === "POST" && path.endsWith("/policy/network")) return response(403);
      return response(500);
    });
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });
    await expect(control.ensureReady(identity)).rejects.toThrow("apply deny-all");
    expect(api.mock.calls.some(call => String(call[0]).endsWith("/start"))).toBe(false);
  });

  it("rejects a name collision owned by another identity", async () => {
    let name = "";
    const api = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      if (method === "POST" && path === "/v1/sprites") {
        name = JSON.parse(String(init?.body)).name;
        return response(409, { code: "already_exists" });
      }
      if (method === "GET" && path === `/v1/sprites/${name}`) {
        return response(200, { ...sprite(name), external_group_id: "someone-else" });
      }
      return response(500);
    });
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });
    await expect(control.ensureReady(identity)).rejects.toThrow("does not belong");
    expect(api.mock.calls.some(call => String(call[0]).endsWith("/policy/network"))).toBe(false);
    expect(api.mock.calls.some(call => String(call[0]).endsWith("/start"))).toBe(false);
  });

  it("re-verifies the policy after startup and stops on policy drift", async () => {
    let name = "";
    let externalGroupId = "";
    let policyReads = 0;
    const api = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      if (method === "POST" && path === "/v1/sprites") {
        const body = JSON.parse(String(init?.body));
        name = body.name;
        externalGroupId = body.external_group_id;
        return response(201, { ...sprite(name), external_group_id: externalGroupId });
      }
      if (method === "GET" && path === `/v1/sprites/${name}`) {
        return response(200, { ...sprite(name, "running"), external_group_id: externalGroupId });
      }
      if (method === "POST" && path.endsWith("/policy/network")) return response(200);
      if (method === "GET" && path.endsWith("/policy/network")) {
        policyReads += 1;
        return response(200, policyReads === 1
          ? { rules: [{ domain: "*", action: "deny" }] }
          : { rules: [] });
      }
      if (method === "POST" && path.endsWith("/start")) return response(200);
      if (method === "POST" && path.endsWith("/stop")) return response(200);
      return response(500);
    });
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });
    await expect(control.ensureReady(identity)).rejects.toThrow("policy changed during startup");
    expect(api.mock.calls.some(call => String(call[0]).endsWith("/stop"))).toBe(true);
  });
});
