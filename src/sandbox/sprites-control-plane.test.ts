import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createSecureSpriteControlPlane, ManagedSpriteGoneError } from "./sprites/control-plane.js";

const identity = { namespace: "preview", sessionId: "session-123" };

function response(status: number, body?: unknown, text = ""): Response {
  const payload = [204, 205, 304].includes(status)
    ? null
    : body === undefined ? text : JSON.stringify(body);
  return new Response(payload, {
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
        expect(body.start).toBe(false);
        expect(body.labels).toContain("engineering-director-managed");
        return response(201, { ...sprite(name), external_group_id: externalGroupId });
      }
      if (method === "GET" && path.endsWith(`/sprites/${name}`)) {
        return response(200, { ...sprite(name, "running"), external_group_id: externalGroupId });
      }
      if (method === "POST" && path.endsWith("/policy/network")) {
        expect(JSON.parse(String(init?.body))).toEqual({ rules: [{ domain: "*", action: "deny" }] });
        return response(200, { rules: [{ domain: "*", action: "deny" }] });
      }
      if (method === "GET" && path.endsWith("/policy/network")) {
        policyReads += 1;
        return response(200, policyReads === 1
          ? { rules: [] }
          : { rules: [{ domain: "*", action: "deny" }] });
      }
      if (method === "POST" && path.endsWith("/start")) return response(200, undefined, "");
      if (method === "GET" && path.startsWith("/v1/sprites/")) return response(404);
      return response(500, { error: "unexpected request" });
    });

    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });
    const result = await control.ensureReady(identity);
    expect(result.status).toBe("running");
    const createIndex = api.mock.calls.findIndex(call =>
      String(call[0]).endsWith("/v1/sprites") && call[1]?.method === "POST");
    const policySetIndex = api.mock.calls.findIndex(call =>
      String(call[0]).endsWith("/policy/network") && call[1]?.method === "POST");
    const startIndex = api.mock.calls.findIndex(call => String(call[0]).endsWith("/start"));
    expect(policySetIndex).toBeGreaterThan(createIndex);
    expect(startIndex).toBeGreaterThan(policySetIndex);
    expect(api.mock.calls.every(call => new URL(String(call[0])).protocol === "https:")).toBe(true);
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
      if (method === "GET" && path.endsWith(`/sprites/${name}`)) {
        return response(200, { ...sprite(name), external_group_id: externalGroupId });
      }
      if (method === "GET" && path.endsWith("/policy/network")) return response(200, { rules: [] });
      if (method === "POST" && path.endsWith("/policy/network")) return response(403);
      if (method === "GET" && path.startsWith("/v1/sprites/")) return response(404);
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
      if (method === "GET" && path.endsWith(`/sprites/${name}`)) {
        return response(200, { ...sprite(name), external_group_id: "someone-else" });
      }
      if (method === "GET" && path.startsWith("/v1/sprites/")) return response(404);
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
    let stopped = false;
    const api = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      if (method === "POST" && path === "/v1/sprites") {
        const body = JSON.parse(String(init?.body));
        name = body.name;
        externalGroupId = body.external_group_id;
        return response(201, { ...sprite(name), external_group_id: externalGroupId });
      }
      if (method === "GET" && path.endsWith(`/sprites/${name}`)) {
        return response(200, { ...sprite(name, stopped ? "cold" : "running"), external_group_id: externalGroupId });
      }
      if (method === "POST" && path.endsWith("/policy/network")) return response(200);
      if (method === "GET" && path.endsWith("/policy/network")) {
        policyReads += 1;
        return response(200, policyReads === 1
          ? { rules: [{ domain: "*", action: "deny" }] }
          : { rules: [] });
      }
      if (method === "POST" && path.endsWith("/start")) return response(200);
      if (method === "POST" && path.endsWith("/stop")) {
        stopped = true;
        return response(200);
      }
      if (method === "GET" && path.startsWith("/v1/sprites/")) return response(404);
      return response(500);
    });
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });
    await expect(control.ensureReady(identity)).rejects.toThrow("policy changed during startup");
    expect(api.mock.calls.some(call => String(call[0]).endsWith("/stop"))).toBe(true);
  });
  it("scopes stop and delete to the exact namespace and session identity", async () => {
    const digest = createHash("sha256")
      .update(identity.namespace)
      .update("\0")
      .update(identity.sessionId)
      .digest("hex");
    const name = `ed-${digest.slice(0, 40)}`;
    const externalGroupId = `engineering-director:${digest}`;
    let stopped = false;
    const api = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      if (method === "GET" && path.endsWith(`/sprites/${name}`)) {
        return response(200, {
          ...sprite(name, stopped ? "cold" : "running"),
          external_group_id: externalGroupId,
        });
      }
      if (method === "POST" && path.endsWith("/stop")) {
        stopped = true;
        return response(200);
      }
      if (method === "DELETE" && path === `/v1/sprites/${name}`) return response(204);
      return response(500);
    });
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });

    await control.stop(identity);
    await control.delete(identity);

    expect(api.mock.calls.some(call => String(call[0]).endsWith("/stop"))).toBe(true);
    expect(api.mock.calls.some(call => call[1]?.method === "DELETE")).toBe(true);
  });

  it("refuses cleanup when a Sprite's external identity does not match the session", async () => {
    let name = "";
    const api = vi.fn<typeof fetch>(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/v1/sprites/")) {
        name = path.split("/").at(-1) ?? "";
        return response(200, { ...sprite(name, "running"), external_group_id: "engineering-director:other" });
      }
      return response(500);
    });
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });

    await expect(control.stop(identity)).rejects.toThrow("exact session identity");
    await expect(control.delete(identity)).rejects.toThrow("exact session identity");
    expect(api.mock.calls.some(call => call[1]?.method === "DELETE")).toBe(false);
  });

  it("reuses an exact-identity Sprite after a concurrent create wins", async () => {
    const digest = createHash("sha256")
      .update(identity.namespace)
      .update("\0")
      .update(identity.sessionId)
      .digest("hex");
    const name = `ed-${digest.slice(0, 40)}`;
    const externalGroupId = `engineering-director:${digest}`;
    let spriteReads = 0;
    const api = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      if (method === "GET" && path.endsWith(`/sprites/${name}`)) {
        spriteReads += 1;
        return spriteReads === 1
          ? response(404)
          : response(200, { ...sprite(name, "running"), external_group_id: externalGroupId });
      }
      if (method === "POST" && path === "/v1/sprites") return response(409, { code: "already_exists" });
      if (method === "GET" && path.endsWith("/policy/network")) {
        return response(200, { rules: [{ domain: "*", action: "deny" }] });
      }
      return response(500);
    });
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });

    const result = await control.ensureReady(identity);

    expect(result.name).toBe(name);
    expect(result.status).toBe("running");
    expect(api.mock.calls.filter(call => String(call[0]).endsWith("/start"))).toHaveLength(0);
  });

  it("resumes an existing stopped Sprite only after verifying its deny-all policy", async () => {
    const digest = createHash("sha256")
      .update(identity.namespace).update("\0").update(identity.sessionId).digest("hex");
    const name = `ed-${digest.slice(0, 40)}`;
    const externalGroupId = `engineering-director:${digest}`;
    let status = "cold";
    let policyReads = 0;
    const api = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      if (method === "GET" && path.endsWith(`/sprites/${name}`)) {
        return response(200, { ...sprite(name, status), external_group_id: externalGroupId });
      }
      if (method === "GET" && path.endsWith("/policy/network")) {
        policyReads += 1;
        return response(200, { rules: [{ domain: "*", action: "deny" }] });
      }
      if (method === "POST" && path.endsWith("/start")) {
        status = "running";
        return response(200);
      }
      return response(500);
    });
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });

    const result = await control.resume(identity);

    expect(result.status).toBe("running");
    expect(policyReads).toBe(2);
    const startIndex = api.mock.calls.findIndex(call => String(call[0]).endsWith("/start"));
    const policyIndex = api.mock.calls.findIndex(call =>
      String(call[0]).endsWith("/policy/network") && (call[1]?.method ?? "GET") === "GET");
    expect(startIndex).toBeGreaterThan(policyIndex);
    expect(api.mock.calls.some(call => String(call[0]).endsWith("/v1/sprites") && call[1]?.method === "POST")).toBe(false);
  });

  it("reports a missing Sprite during resume without creating a replacement", async () => {
    const api = vi.fn<typeof fetch>(async () => response(404));
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });

    await expect(control.resume(identity)).rejects.toBeInstanceOf(ManagedSpriteGoneError);
    expect(api.mock.calls.some(call => call[1]?.method === "POST")).toBe(false);
  });

  it("stops and refuses to resume an existing Sprite whose deny-all policy drifted", async () => {
    const digest = createHash("sha256")
      .update(identity.namespace).update("\0").update(identity.sessionId).digest("hex");
    const name = `ed-${digest.slice(0, 40)}`;
    const externalGroupId = `engineering-director:${digest}`;
    let status = "running";
    let stopped = false;
    const api = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      if (method === "GET" && path.endsWith(`/sprites/${name}`)) {
        return response(200, { ...sprite(name, status), external_group_id: externalGroupId });
      }
      if (method === "GET" && path.endsWith("/policy/network")) return response(200, { rules: [] });
      if (method === "POST" && path.endsWith("/stop")) {
        status = "cold";
        stopped = true;
        return response(200);
      }
      return response(500);
    });
    const control = createSecureSpriteControlPlane({ token: "test-token", fetch: api });

    await expect(control.resume(identity)).rejects.toThrow("deny-all policy");
    expect(stopped).toBe(true);
    expect(api.mock.calls.some(call => String(call[0]).endsWith("/start"))).toBe(false);
    expect(api.mock.calls.some(call =>
      String(call[0]).endsWith("/policy/network") && call[1]?.method === "POST")).toBe(false);
  });

});