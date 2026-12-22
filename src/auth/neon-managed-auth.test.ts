import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { neonManagedAuth, verifyNeonAccessToken } from "./neon-managed-auth.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const userSubject = "managed-auth-subject-a";

describe("Neon Managed Better Auth verification", () => {
  let jwks: ReturnType<typeof createLocalJWKSet>;
  let validToken: string;
  let expiredToken: string;

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair("ES256");
    const jwk = await exportJWK(publicKey);
    jwks = createLocalJWKSet({
      keys: [{ ...jwk, kid: "engineering-director-test", alg: "ES256", use: "sig" }],
    });

    validToken = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: "engineering-director-test" })
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(privateKey);

    expiredToken = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: "engineering-director-test" })
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("0s")
      .sign(privateKey);
  });

  it("verifies signature and requires a bounded subject and expiration", async () => {
    await expect(verifyNeonAccessToken(validToken, jwks)).resolves.toEqual({ userSubject });
    await expect(verifyNeonAccessToken(expiredToken, jwks)).rejects.toThrow();
  });

  it("maps a verified identity to a tenant-scoped Eve user principal", async () => {
    const resolveMembership = vi.fn(async () => ({
      tenantId,
      userSubject,
      role: "owner" as const,
    }));
    const auth = neonManagedAuth({ jwks, resolveMembership });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validToken}`,
        "x-engineering-director-tenant": tenantId,
      },
    });

    await expect(auth(request)).resolves.toMatchObject({
      authenticator: "neon-managed-better-auth",
      principalId: `${tenantId}:${userSubject}`,
      principalType: "user",
      subject: userSubject,
      attributes: { tenantId, tenantRole: "owner", userSubject },
    });
    expect(resolveMembership).toHaveBeenCalledWith(tenantId, userSubject);
  });

  it("skips requests without a bearer token so trusted service auth can continue", async () => {
    const resolveMembership = vi.fn();
    const auth = neonManagedAuth({ jwks, resolveMembership });
    const request = new Request("https://agent.example.test/eve/v1/session");

    await expect(auth(request)).resolves.toBeNull();
    expect(resolveMembership).not.toHaveBeenCalled();
  });

  it("selects or bootstraps a personal tenant when no tenant header is supplied", async () => {
    const resolveDefaultMembership = vi.fn(async () => ({
      tenantId,
      userSubject,
      role: "owner" as const,
    }));
    const auth = neonManagedAuth({ jwks, resolveDefaultMembership });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: { authorization: `Bearer ${validToken}` },
    });

    await expect(auth(request)).resolves.toMatchObject({
      authenticator: "neon-managed-better-auth",
      principalId: `${tenantId}:${userSubject}`,
      attributes: { tenantId, tenantRole: "owner", userSubject },
    });
    expect(resolveDefaultMembership).toHaveBeenCalledWith(userSubject);
  });

  it("requires tenant selection when the user belongs to multiple active tenants", async () => {
    const auth = neonManagedAuth({
      jwks,
      resolveDefaultMembership: vi.fn(async () => null),
    });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: { authorization: `Bearer ${validToken}` },
    });

    await expect(auth(request)).rejects.toThrow("Choose one of your organizations");
  });

  it("rejects invalid bearer tokens even when no tenant is selected", async () => {
    const auth = neonManagedAuth({ jwks });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: { authorization: "Bearer invalid.token.value" },
    });

    await expect(auth(request)).rejects.toThrow("invalid or expired");
  });;

  it("rejects users without an active tenant membership", async () => {
    const auth = neonManagedAuth({ jwks, resolveMembership: vi.fn(async () => null) });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validToken}`,
        "x-engineering-director-tenant": tenantId,
      },
    });

    await expect(auth(request)).rejects.toThrow("do not have access");
  });

  it("fails closed with a service error when membership storage is unavailable", async () => {
    const auth = neonManagedAuth({
      jwks,
      resolveMembership: vi.fn(async () => { throw new Error("database unavailable"); }),
    });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validToken}`,
        "x-engineering-director-tenant": tenantId,
      },
    });

    await expect(auth(request)).rejects.toThrow("could not be verified");
  });
});
