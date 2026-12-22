import type { SessionContext } from "eve/context";
import { describe, expect, it } from "vitest";
import { requireTenantCaller, requireWorkspaceCaller, requireWorkspaceRepository } from "./tenant-caller.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const userSubject = "managed-auth-subject-a";
const repositoryUrl = "https://github.com/owner/repo";

function context(overrides: Record<string, unknown> = {}): SessionContext {
  return {
    session: {
      auth: {
        current: {
          authenticator: "neon-managed-better-auth",
          principalId: `${tenantId}:${userSubject}`,
          principalType: "user",
          subject: userSubject,
          attributes: {
            tenantId,
            userSubject,
            tenantRole: "owner",
            ...overrides,
          },
        },
      },
    },
  } as unknown as SessionContext;
}

describe("requireTenantCaller", () => {
  it("returns tenant identity from the verified Eve session context", () => {
    expect(requireTenantCaller(context())).toEqual({
      tenantId,
      userSubject,
      tenantRole: "owner",
      principalId: `${tenantId}:${userSubject}`,
    });
  });

  it("rejects non-user principals and missing tenant attributes", () => {
    const service = context();
    (service.session.auth.current as { principalType: string }).principalType = "service";
    expect(() => requireTenantCaller(service)).toThrow("authenticated tenant user");

    const missing = context({ tenantId: undefined });
    expect(() => requireTenantCaller(missing)).toThrow("authenticated tenant user");
  });

  it("rejects an unscoped or mismatched principal identity", () => {
    const mismatch = context();
    (mismatch.session.auth.current as { principalId: string }).principalId = userSubject;
    expect(() => requireTenantCaller(mismatch)).toThrow("authenticated tenant user");
  });

  it("rejects roles outside the application membership policy", () => {
    expect(() => requireTenantCaller(context({ tenantRole: "root" }))).toThrow(
      "authenticated tenant user",
    );
  });
});


describe("requireWorkspaceCaller", () => {
  const workspaceId = "20000000-0000-4000-8000-000000000002";

  it("returns only a workspace ID already present in verified route-auth attributes", () => {
    expect(requireWorkspaceCaller(context({ workspaceId, workspaceRepositoryUrl: repositoryUrl }))).toEqual({
      tenantId,
      userSubject,
      tenantRole: "owner",
      principalId: `${tenantId}:${userSubject}`,
      workspaceId,
      repositoryUrl,
    });
  });

  it("rejects missing or malformed workspace scope", () => {
    expect(() => requireWorkspaceCaller(context())).toThrow("authenticated workspace user");
    expect(() =>
      requireWorkspaceCaller(context({ workspaceId, workspaceRepositoryUrl: "not-a-url" })),
    ).toThrow("authenticated workspace user");
    expect(() =>
      requireWorkspaceCaller(context({ workspaceId: "not-a-uuid", workspaceRepositoryUrl: repositoryUrl })),
    ).toThrow("authenticated workspace user");
  });
});


describe("requireWorkspaceRepository", () => {
  const workspaceId = "20000000-0000-4000-8000-000000000002";
  it("accepts only the repository attached to the verified workspace", () => {
    expect(requireWorkspaceRepository(context({ workspaceId, workspaceRepositoryUrl: repositoryUrl }), repositoryUrl)).toMatchObject({ workspaceId, repositoryUrl });
  });
  it("rejects a different repository even when it is a valid GitHub target", () => {
    expect(() => requireWorkspaceRepository(context({ workspaceId, workspaceRepositoryUrl: repositoryUrl }), "https://github.com/another-owner/another-repo")).toThrow("does not match the selected workspace");
  });
});
