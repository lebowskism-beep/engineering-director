import { describe, expect, it } from "vitest";
import type { SessionContext } from "eve/context";
import {
  APPRENTICE_OAUTH_TOOL_SCOPES,
  OAuthToolScopeError,
  requireOAuthToolScopes,
} from "./oauth-tool-scopes.js";

function context(attributes: Record<string, unknown>): SessionContext {
  return {
    session: {
      auth: {
        current: { attributes },
      },
    },
  } as unknown as SessionContext;
}

describe("external-agent OAuth scope enforcement", () => {
  it("accepts an OAuth client with the exact required scope", () => {
    expect(requireOAuthToolScopes(context({
      oauthClientId: "approved-nova-client",
      oauthScopes: ["openid", APPRENTICE_OAUTH_TOOL_SCOPES.projectRead],
    }), APPRENTICE_OAUTH_TOOL_SCOPES.projectRead)).toMatchObject({
      clientId: "approved-nova-client",
      scopes: ["openid", APPRENTICE_OAUTH_TOOL_SCOPES.projectRead],
    });
  });

  it("requires every scope for a multi-capability operation", () => {
    expect(() => requireOAuthToolScopes(context({
      oauthClientId: "approved-nova-client",
      oauthScopes: [APPRENTICE_OAUTH_TOOL_SCOPES.projectRead],
    }), [
      APPRENTICE_OAUTH_TOOL_SCOPES.projectRead,
      APPRENTICE_OAUTH_TOOL_SCOPES.patchSubmit,
    ])).toThrowError(OAuthToolScopeError);
  });

  it("rejects ordinary session tokens without OAuth client metadata", () => {
    expect(() => requireOAuthToolScopes(context({
      userSubject: "user-1",
      tenantId: "10000000-0000-4000-8000-000000000001",
    }), APPRENTICE_OAUTH_TOOL_SCOPES.projectRead)).toThrowError(
      expect.objectContaining({ code: "oauth_client_required" }),
    );
  });

  it("does not treat generic OpenID scopes as Apprentice permissions", () => {
    expect(() => requireOAuthToolScopes(context({
      oauthClientId: "approved-nova-client",
      oauthScopes: ["openid", "offline_access", "profile"],
    }), APPRENTICE_OAUTH_TOOL_SCOPES.projectRead)).toThrowError(
      expect.objectContaining({ code: "oauth_scope_missing" }),
    );
  });

  it("rejects malformed or empty scope claims", () => {
    for (const oauthScopes of [undefined, "apprentice:project.read", [1, null], []]) {
      expect(() => requireOAuthToolScopes(context({
        oauthClientId: "approved-nova-client",
        oauthScopes,
      }), APPRENTICE_OAUTH_TOOL_SCOPES.projectRead)).toThrow();
    }
  });
});
