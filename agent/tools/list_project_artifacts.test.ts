import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireWorkspaceCaller: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  listProjectArtifacts: vi.fn(),
  resolveAgentModelRoutingMode: vi.fn(),
  requireOAuthToolScopesIfExternalClient: vi.fn(),
}));

vi.mock("eve/tools", () => ({ defineTool: (definition: unknown) => definition }));
vi.mock("../../src/auth/tenant-caller.js", () => ({ requireWorkspaceCaller: mocks.requireWorkspaceCaller }));
vi.mock("../../src/auth/oauth-tool-scopes.js", () => ({ APPRENTICE_OAUTH_TOOL_SCOPES: { artifactRead: "apprentice:artifact.read" }, requireOAuthToolScopesIfExternalClient: mocks.requireOAuthToolScopesIfExternalClient }));
vi.mock("../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
}));
vi.mock("../../src/db/project-artifacts.js", () => ({ listProjectArtifacts: mocks.listProjectArtifacts }));
vi.mock("../lib/direct-models.js", () => ({
  resolveAgentModelRoutingMode: mocks.resolveAgentModelRoutingMode,
}));

import listProjectArtifactsTool from "./list_project_artifacts.js";

const caller = {
  tenantId: "11000000-0000-4000-8000-000000000001",
  workspaceId: "22000000-0000-4000-8000-000000000002",
  userSubject: "verified-owner",
};
const orchestrationId = "33000000-0000-4000-8000-000000000003";
const artifact = {
  artifactId: "44000000-0000-4000-8000-000000000004",
  tenantId: caller.tenantId,
  workspaceId: caller.workspaceId,
  orchestrationId,
  taskId: null,
  artifactName: "desktop-build",
  version: 1,
  filename: "app.zip",
  mediaType: "application/zip",
  byteSize: 128,
  sha256: "a".repeat(64),
  storage: { provider: "neon_object_storage", bucket: "engineering-workspaces", objectKey: "private-object-key" },
  sourceCommit: "b".repeat(40),
  sourceSnapshotSha256: "c".repeat(64),
  producingLane: "local-worker",
  validation: [],
  acceptanceStatus: "pending",
  acceptanceNote: null,
  acceptedBySubject: null,
  acceptedAt: null,
  createdAt: "2026-12-29T12:00:00.000Z",
};
const definition = listProjectArtifactsTool as unknown as {
  execute(input: { orchestrationId: string; limit: number }, context: unknown): Promise<Record<string, any>>;
};

describe("list_project_artifacts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveAgentModelRoutingMode.mockReturnValue("local");
    mocks.requireWorkspaceCaller.mockReturnValue(caller);
    mocks.requireOAuthToolScopesIfExternalClient.mockReturnValue(null);
    mocks.listProjectArtifacts.mockResolvedValue([artifact]);
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown) => unknown) => work({ query: vi.fn() }),
    );
  });

  it("returns finalized artifact evidence from only the authenticated workspace", async () => {
    const result = await definition.execute({ orchestrationId, limit: 12 }, {});
    expect(mocks.requireOAuthToolScopesIfExternalClient).toHaveBeenCalledWith(expect.anything(), "apprentice:artifact.read");\n    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith({
      userSubject: caller.userSubject,
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
    }, expect.any(Function));
    expect(mocks.listProjectArtifacts).toHaveBeenCalledWith(expect.anything(), {
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      orchestrationId,
      limit: 12,
    });
    expect(result).toMatchObject({
      available: true,
      scope: "current_authenticated_workspace",
      artifacts: [{ artifactId: artifact.artifactId, producingLane: "local-worker", sha256: artifact.sha256 }],
    });
    expect(result.artifacts[0]).not.toHaveProperty("storage");
    expect(JSON.stringify(result)).not.toContain("private-object-key");
  });

  it("blocks an external OAuth client without artifact-read permission", async () => {\n    mocks.requireOAuthToolScopesIfExternalClient.mockImplementation(() => { throw new Error("oauth_scope_missing"); });\n    await expect(definition.execute({ orchestrationId, limit: 12 }, { session: { auth: { current: { attributes: { oauthClientId: "nova" } } } } })).rejects.toThrow("oauth_scope_missing");\n    expect(mocks.listProjectArtifacts).not.toHaveBeenCalled();\n  });\n\n  it("refuses confidential artifact metadata on hosted or unknown model routes", async () => {
    mocks.resolveAgentModelRoutingMode.mockReturnValue("hosted");
    const result = await definition.execute({ orchestrationId, limit: 12 }, {});
    expect(result).toMatchObject({ available: false, reason: "project_confidential_requires_local_route" });
    expect(mocks.requireWorkspaceCaller).not.toHaveBeenCalled();
    expect(mocks.listProjectArtifacts).not.toHaveBeenCalled();
  });

  it("ignores spoofed tenant and workspace values in tool context", async () => {
    await definition.execute({ orchestrationId, limit: 12 }, {
      tenantId: "attacker-tenant",
      workspaceId: "attacker-workspace",
      userSubject: "attacker",
    });
    expect(mocks.listProjectArtifacts).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
    }));
  });
});
