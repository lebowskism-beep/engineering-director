import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signDatabaseIdentityContext } from "./signed-context.js";

const activeKey = Buffer.alloc(32, 0x41).toString("base64url");
const previousKey = Buffer.alloc(32, 0x42).toString("base64url");
const env = {
  DATABASE_CONTEXT_ACTIVE_KEY_ID: "key-2026-02",
  DATABASE_CONTEXT_SIGNING_KEYS: JSON.stringify({
    "key-2026-02": activeKey,
    "key-2026-01": previousKey,
  }),
};
const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "30000000-0000-4000-8000-000000000003";

describe("signDatabaseIdentityContext", () => {
  it("signs a canonical tenant envelope with a bounded lifetime", () => {
    const signed = signDatabaseIdentityContext(
      {
        kind: "tenant",
        userSubject: "subject-a",
        tenantId,
        workspaceId,
      },
      { env, nowSeconds: 1_800_000_000 },
    );
    const claims = JSON.parse(signed.payload) as Record<string, unknown>;

    expect(claims).toMatchObject({
      v: "1",
      kid: "key-2026-02",
      aud: "engineering-director-db",
      kind: "tenant",
      sub: "subject-a",
      tenant: tenantId,
      workspace: workspaceId,
      iat: "1800000000",
      exp: "1800000180",
    });
    expect(claims.nonce).toEqual(expect.any(String));
    expect(signed.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(signed.signature).toBe(
      createHmac("sha256", Buffer.from(activeKey, "base64url"))
        .update(signed.payload, "utf8")
        .digest("hex"),
    );
  });

  it("creates a subject-only context for membership discovery", () => {
    const signed = signDatabaseIdentityContext(
      { kind: "subject", userSubject: "subject-a" },
      { env, nowSeconds: 1_800_000_000 },
    );
    const claims = JSON.parse(signed.payload) as Record<string, unknown>;

    expect(claims.kind).toBe("subject");
    expect(claims.sub).toBe("subject-a");
    expect(claims.tenant).toBeNull();
    expect(claims.workspace).toBeNull();
  });


  it("creates a distinct bootstrap context for first-tenant provisioning", () => {
    const signed = signDatabaseIdentityContext(
      { kind: "bootstrap", userSubject: "subject-a" },
      { env, nowSeconds: 1_800_000_000 },
    );
    const claims = JSON.parse(signed.payload) as Record<string, unknown>;

    expect(claims.kind).toBe("bootstrap");
    expect(claims.sub).toBe("subject-a");
    expect(claims.tenant).toBeNull();
    expect(claims.workspace).toBeNull();
  });


  it("creates a narrowly named service context for the termination reconciler", () => {
    const signed = signDatabaseIdentityContext(
      { kind: "service", service: "sprites-termination-reconciler" },
      { env, nowSeconds: 1_800_000_000 },
    );
    const claims = JSON.parse(signed.payload) as Record<string, unknown>;

    expect(claims).toMatchObject({
      kind: "service",
      service: "sprites-termination-reconciler",
      sub: "sprites-termination-reconciler",
      tenant: null,
      workspace: null,
    });
    expect(signed.signature).toMatch(/^[0-9a-f]{64}$/);
  });

  it("uses the active key while allowing an overlapping previous key in configuration", () => {
    const signed = signDatabaseIdentityContext(
      { kind: "subject", userSubject: "subject-a" },
      { env, nowSeconds: 1_800_000_000 },
    );
    expect(JSON.parse(signed.payload).kid).toBe("key-2026-02");
  });

  it("rejects missing, malformed, short, or incomplete keyrings", () => {
    const cases = [
      {},
      {
        DATABASE_CONTEXT_ACTIVE_KEY_ID: "active",
        DATABASE_CONTEXT_SIGNING_KEYS: "{",
      },
      {
        DATABASE_CONTEXT_ACTIVE_KEY_ID: "active",
        DATABASE_CONTEXT_SIGNING_KEYS: JSON.stringify({ active: "short" }),
      },
      {
        DATABASE_CONTEXT_ACTIVE_KEY_ID: "missing",
        DATABASE_CONTEXT_SIGNING_KEYS: JSON.stringify({ active: activeKey }),
      },
      {
        DATABASE_CONTEXT_ACTIVE_KEY_ID: "active",
        DATABASE_CONTEXT_SIGNING_KEYS: JSON.stringify({
          active: activeKey,
          previous: previousKey,
          older: activeKey,
        }),
      },
    ];
    for (const invalidEnv of cases) {
      expect(() =>
        signDatabaseIdentityContext(
          { kind: "subject", userSubject: "subject-a" },
          { env: invalidEnv },
        ),
      ).toThrow(/Database context/);
    }
  });

  it("rejects invalid subjects, tenant IDs, and workspace IDs", () => {
    expect(() =>
      signDatabaseIdentityContext(
        { kind: "subject", userSubject: "subject\nforged" },
        { env },
      ),
    ).toThrow("Database identity context is invalid.");

    expect(() =>
      signDatabaseIdentityContext(
        { kind: "service", service: "unapproved-service" as "sprites-termination-reconciler" },
        { env },
      ),
    ).toThrow("Database identity context is invalid.");
    expect(() =>
      signDatabaseIdentityContext(
        {
          kind: "tenant",
          userSubject: "subject-a",
          tenantId: "not-a-uuid",
        },
        { env },
      ),
    ).toThrow("Database identity context is invalid.");
    expect(() =>
      signDatabaseIdentityContext(
        {
          kind: "tenant",
          userSubject: "subject-a",
          tenantId,
          workspaceId: "not-a-uuid",
        },
        { env },
      ),
    ).toThrow("Database identity context is invalid.");
  });

  it("rejects invalid context clocks", () => {
    expect(() =>
      signDatabaseIdentityContext(
        { kind: "subject", userSubject: "subject-a" },
        { env, nowSeconds: Number.NaN },
      ),
    ).toThrow("Database context clock is invalid.");
  });
});
