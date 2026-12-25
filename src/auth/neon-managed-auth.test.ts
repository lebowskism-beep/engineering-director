import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  authenticateNeonUser,
  neonManagedAuth,
  verifyNeonAccessToken,
  verifyNeonOAuthAccessToken,
} from "./neon-managed-auth.js";
import { DEFAULT_AGENT_MODEL } from "../ai/model-catalog.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const userSubject = "managed-auth-subject-a";
const issuer = "https://auth.example.test";
const authBaseUrl = `${issuer}/neondb/auth`;
const oauthResource = "https://api.example.test";
const oauthClientId = "engineering-director-preview-client";
const oauthConfig = {
  issuer: authBaseUrl,
  resource: oauthResource,
  clientIds: [oauthClientId],
};

describe("Neon Managed Better Auth verification", () => {
  let jwks: ReturnType<typeof createLocalJWKSet>;
  let validToken: string;
  let expiredToken: string;
  let wrongIssuerToken: string;
  let wrongAudienceToken: string;
  let fullPathIssuerToken: string;
  let validOAuthToken: string;
  let expiredOAuthToken: string;
  let wrongOAuthIssuerToken: string;
  let wrongOAuthAudienceToken: string;
  let wrongOAuthClientToken: string;
  let wrongOAuthTypeToken: string;

  beforeAll(async () => {
    vi.stubEnv("NEON_AUTH_BASE_URL", authBaseUrl);
    const { publicKey, privateKey } = await generateKeyPair("EdDSA");
    const jwk = await exportJWK(publicKey);
    jwks = createLocalJWKSet({
      keys: [{ ...jwk, kid: "engineering-director-test", alg: "EdDSA", use: "sig" }],
    });

    validToken = await new SignJWT({})
      .setProtectedHeader({ alg: "EdDSA", kid: "engineering-director-test" })
      .setIssuer(issuer)
      .setAudience(issuer)
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(privateKey);

    expiredToken = await new SignJWT({})
      .setProtectedHeader({ alg: "EdDSA", kid: "engineering-director-test" })
      .setIssuer(issuer)
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("0s")
      .sign(privateKey);

    wrongIssuerToken = await new SignJWT({})
      .setProtectedHeader({ alg: "EdDSA", kid: "engineering-director-test" })
      .setIssuer("https://attacker.example.test")
      .setAudience(issuer)
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(privateKey);

    wrongAudienceToken = await new SignJWT({})
      .setProtectedHeader({ alg: "EdDSA", kid: "engineering-director-test" })
      .setIssuer(issuer)
      .setAudience("https://attacker.example.test")
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(privateKey);

    fullPathIssuerToken = await new SignJWT({})
      .setProtectedHeader({ alg: "EdDSA", kid: "engineering-director-test" })
      .setIssuer(authBaseUrl)
      .setAudience(authBaseUrl)
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(privateKey);

    const oauthClaims = {
      client_id: oauthClientId,
      scope: "openid offline_access",
    };
    const oauthAudiences = [oauthResource, `${authBaseUrl}/oauth2/userinfo`];

    validOAuthToken = await new SignJWT(oauthClaims)
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "engineering-director-test" })
      .setIssuer(authBaseUrl)
      .setAudience(oauthAudiences)
      .setSubject(userSubject)
      .setIssuedAt()
      .setJti("oauth-token-contract-valid")
      .setExpirationTime("1h")
      .sign(privateKey);

    expiredOAuthToken = await new SignJWT(oauthClaims)
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "engineering-director-test" })
      .setIssuer(authBaseUrl)
      .setAudience(oauthAudiences)
      .setSubject(userSubject)
      .setIssuedAt()
      .setJti("oauth-token-contract-expired")
      .setExpirationTime("0s")
      .sign(privateKey);

    wrongOAuthIssuerToken = await new SignJWT(oauthClaims)
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "engineering-director-test" })
      .setIssuer(`${authBaseUrl}/wrong`)
      .setAudience(oauthAudiences)
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);

    wrongOAuthAudienceToken = await new SignJWT(oauthClaims)
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "engineering-director-test" })
      .setIssuer(authBaseUrl)
      .setAudience("https://attacker.example.test")
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);

    wrongOAuthClientToken = await new SignJWT({ ...oauthClaims, client_id: "attacker-client" })
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "engineering-director-test" })
      .setIssuer(authBaseUrl)
      .setAudience(oauthAudiences)
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);

    wrongOAuthTypeToken = await new SignJWT(oauthClaims)
      .setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid: "engineering-director-test" })
      .setIssuer(authBaseUrl)
      .setAudience(oauthAudiences)
      .setSubject(userSubject)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("verifies EdDSA signatures, exact issuer, bounded subject, and expiration", async () => {
    await expect(verifyNeonAccessToken(validToken, jwks, issuer)).resolves.toEqual({ userSubject });
    await expect(verifyNeonAccessToken(expiredToken, jwks, issuer)).rejects.toThrow();
    await expect(verifyNeonAccessToken(wrongIssuerToken, jwks, issuer)).rejects.toThrow();
    await expect(verifyNeonAccessToken(wrongAudienceToken, jwks, issuer)).rejects.toThrow();
    await expect(verifyNeonAccessToken(fullPathIssuerToken, jwks, issuer)).rejects.toThrow();
  });

  it("verifies Neon OAuth access tokens with a separate issuer, resource audience, type, and client allowlist", async () => {
    await expect(verifyNeonOAuthAccessToken(validOAuthToken, jwks, oauthConfig)).resolves.toEqual({
      userSubject,
      clientId: oauthClientId,
      scopes: ["openid", "offline_access"],
    });
    await expect(verifyNeonOAuthAccessToken(wrongOAuthIssuerToken, jwks, oauthConfig)).rejects.toThrow();
    await expect(verifyNeonOAuthAccessToken(wrongOAuthAudienceToken, jwks, oauthConfig)).rejects.toThrow();
    await expect(verifyNeonOAuthAccessToken(wrongOAuthClientToken, jwks, oauthConfig)).rejects.toThrow();
    await expect(verifyNeonOAuthAccessToken(wrongOAuthTypeToken, jwks, oauthConfig)).rejects.toThrow();
    await expect(verifyNeonOAuthAccessToken(expiredOAuthToken, jwks, oauthConfig)).rejects.toThrow();

    // The two Neon token classes must never be interchangeable.
    await expect(verifyNeonOAuthAccessToken(validToken, jwks, oauthConfig)).rejects.toThrow();
    await expect(verifyNeonAccessToken(validOAuthToken, jwks, issuer)).rejects.toThrow();
  });

  it("authenticates an OAuth access token through the tenant-scoped Eve principal path", async () => {
    const resolveMembership = vi.fn(async () => ({
      tenantId,
      userSubject,
      role: "owner" as const,
    }));
    const auth = neonManagedAuth({
      jwks,
      issuer,
      oauth: oauthConfig,
      resolveMembership,
      resolveDefaultWorkspaces: vi.fn(async () => []),
      resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL),
    });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validOAuthToken}`,
        "x-engineering-director-tenant": tenantId,
      },
    });

    await expect(auth(request)).resolves.toMatchObject({
      authenticator: "neon-managed-better-auth",
      principalId: `${tenantId}:${userSubject}`,
      subject: userSubject,
      attributes: { tenantId, tenantRole: "owner", userSubject },
    });
    expect(resolveMembership).toHaveBeenCalledWith(tenantId, userSubject);
  });

  it("maps a verified identity to a tenant-scoped Eve user principal", async () => {
    const resolveMembership = vi.fn(async () => ({
      tenantId,
      userSubject,
      role: "owner" as const,
    }));
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL),
      jwks,
      resolveMembership,
      resolveDefaultWorkspaces: vi.fn(async () => []),
    });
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
      attributes: { tenantId, tenantRole: "owner", userSubject, modelId: DEFAULT_AGENT_MODEL },
    });
    expect(resolveMembership).toHaveBeenCalledWith(tenantId, userSubject);
  });

  it("attaches the user's allowlisted model preference to the verified Eve identity", async () => {
    const resolveModelPreference = vi.fn(async () => "z-ai/glm-5.3:free" as const);
    const auth = neonManagedAuth({
      jwks,
      resolveMembership: vi.fn(async () => ({
        tenantId,
        userSubject,
        role: "owner" as const,
      })),
      resolveDefaultWorkspaces: vi.fn(async () => []),
      resolveModelPreference,
    });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validToken}`,
        "x-engineering-director-tenant": tenantId,
      },
    });

    await expect(auth(request)).resolves.toMatchObject({
      attributes: { modelId: "z-ai/glm-5.3:free" },
    });
    expect(resolveModelPreference).toHaveBeenCalledWith(userSubject);
  });

  it("ignores legacy paid preferences and selects the reviewed free default", async () => {
    const auth = neonManagedAuth({ jwks, resolveMembership: vi.fn(async () => ({ tenantId, userSubject, role: "owner" as const })), resolveDefaultWorkspaces: vi.fn(async () => []), resolveModelPreference: vi.fn(async () => "openai/gpt-5.5" as never) });
    const request = new Request("https://agent.example.test/eve/v1/session", { headers: { authorization: `Bearer ${validToken}`, "x-engineering-director-tenant": tenantId } });
    await expect(auth(request)).resolves.toMatchObject({ attributes: { modelId: DEFAULT_AGENT_MODEL } });
  });

  it("falls back to the reviewed default when model preference storage is unavailable", async () => {
    const auth = neonManagedAuth({
      jwks,
      resolveMembership: vi.fn(async () => ({
        tenantId,
        userSubject,
        role: "owner" as const,
      })),
      resolveDefaultWorkspaces: vi.fn(async () => []),
      resolveModelPreference: vi.fn(async () => {
        throw new Error("database unavailable");
      }),
    });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validToken}`,
        "x-engineering-director-tenant": tenantId,
      },
    });

    await expect(auth(request)).resolves.toMatchObject({
      attributes: { modelId: DEFAULT_AGENT_MODEL },
    });
  });

  it("skips requests without a bearer token so trusted service auth can continue", async () => {
    const resolveMembership = vi.fn();
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL), jwks, resolveMembership });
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
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL),
      jwks,
      resolveDefaultMembership,
      resolveDefaultWorkspaces: vi.fn(async () => []),
    });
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
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL),
      jwks,
      resolveDefaultMembership: vi.fn(async () => null),
    });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: { authorization: `Bearer ${validToken}` },
    });

    await expect(auth(request)).rejects.toThrow("Choose one of your organizations");
  });

  it("rejects invalid bearer tokens even when no tenant is selected", async () => {
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL), jwks });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: { authorization: "Bearer invalid.token.value" },
    });

    await expect(auth(request)).rejects.toThrow("invalid or expired");
  });

  it("adds a workspace scope only after checking active tenant membership", async () => {
    const workspaceId = "20000000-0000-4000-8000-000000000002";
    const resolveMembership = vi.fn(async () => ({
      tenantId,
      userSubject,
      role: "owner" as const,
    }));
    const resolveWorkspace = vi.fn(async () => ({
      tenantId,
      workspaceId,
      userSubject,
      role: "owner" as const,
      status: "active" as const,
    }));
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL), jwks, resolveMembership, resolveWorkspace });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validToken}`,
        "x-engineering-director-tenant": tenantId,
        "x-engineering-director-workspace": workspaceId,
      },
    });

    await expect(auth(request)).resolves.toMatchObject({
      principalId: `${tenantId}:${userSubject}`,
      attributes: { tenantId, workspaceId, tenantRole: "owner", userSubject, modelId: DEFAULT_AGENT_MODEL },
    });
    expect(resolveWorkspace).toHaveBeenCalledWith(tenantId, workspaceId, userSubject);
  });

  it("automatically selects the only active workspace", async () => {
    const workspaceId = "20000000-0000-4000-8000-000000000002";
    const resolveDefaultMembership = vi.fn(async () => ({
      tenantId,
      userSubject,
      role: "owner" as const,
    }));
    const resolveDefaultWorkspaces = vi.fn(async () => [{
      tenantId,
      workspaceId,
      userSubject,
      role: "owner" as const,
      status: "active" as const,
    }]);
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL), jwks, resolveDefaultMembership, resolveDefaultWorkspaces });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: { authorization: `Bearer ${validToken}` },
    });

    await expect(auth(request)).resolves.toMatchObject({
      principalId: `${tenantId}:${userSubject}`,
      attributes: { tenantId, workspaceId, tenantRole: "owner", userSubject },
    });
    expect(resolveDefaultWorkspaces).toHaveBeenCalledWith(tenantId, userSubject);
  });

  it("requires workspace selection when multiple active workspaces exist", async () => {
    const workspace = (id: string) => ({
      tenantId,
      workspaceId: id,
      userSubject,
      role: "owner" as const,
      status: "active" as const,
    });
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL),
      jwks,
      resolveDefaultMembership: vi.fn(async () => ({
        tenantId,
        userSubject,
        role: "owner" as const,
      })),
      resolveDefaultWorkspaces: vi.fn(async () => [
        workspace("20000000-0000-4000-8000-000000000002"),
        workspace("30000000-0000-4000-8000-000000000003"),
      ]),
    });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: { authorization: `Bearer ${validToken}` },
    });

    await expect(auth(request)).rejects.toThrow("Choose one of your workspaces");
  });

  it("leaves workspace scope unset when the tenant has no active workspaces", async () => {
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL),
      jwks,
      resolveDefaultMembership: vi.fn(async () => ({
        tenantId,
        userSubject,
        role: "owner" as const,
      })),
      resolveDefaultWorkspaces: vi.fn(async () => []),
    });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: { authorization: `Bearer ${validToken}` },
    });

    await expect(auth(request)).resolves.toMatchObject({
      attributes: { tenantId, tenantRole: "owner", userSubject },
    });
    await expect(auth(request)).resolves.not.toHaveProperty("attributes.workspaceId");
  });

  it("rejects workspace selection without an explicit tenant header", async () => {
    const resolveDefaultMembership = vi.fn(async () => ({
      tenantId,
      userSubject,
      role: "owner" as const,
    }));
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL), jwks, resolveDefaultMembership });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validToken}`,
        "x-engineering-director-workspace": "20000000-0000-4000-8000-000000000002",
      },
    });

    await expect(auth(request)).rejects.toThrow("Select a valid organization");
    expect(resolveDefaultMembership).not.toHaveBeenCalled();
  });

  it("rejects archived or quarantined workspace selections", async () => {
    const resolveMembership = vi.fn(async () => ({
      tenantId,
      userSubject,
      role: "owner" as const,
    }));
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL),
      jwks,
      resolveMembership,
      resolveWorkspace: vi.fn(async () => ({
        tenantId,
        workspaceId: "20000000-0000-4000-8000-000000000002",
        userSubject,
        role: "owner" as const,
        status: "quarantined" as const,
      })),
    });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validToken}`,
        "x-engineering-director-tenant": tenantId,
        "x-engineering-director-workspace": "20000000-0000-4000-8000-000000000002",
      },
    });

    await expect(auth(request)).rejects.toThrow("active workspace");
  });

  it("rejects users without an active tenant membership", async () => {
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL), jwks, resolveMembership: vi.fn(async () => null) });
    const request = new Request("https://agent.example.test/eve/v1/session", {
      headers: {
        authorization: `Bearer ${validToken}`,
        "x-engineering-director-tenant": tenantId,
      },
    });

    await expect(auth(request)).rejects.toThrow("do not have access");
  });

  it("fails closed with a service error when membership storage is unavailable", async () => {
    const auth = neonManagedAuth({ resolveModelPreference: vi.fn(async () => DEFAULT_AGENT_MODEL),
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
