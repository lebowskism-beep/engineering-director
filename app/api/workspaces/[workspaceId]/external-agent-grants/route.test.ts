import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  isApprovedNeonOAuthClientId: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  createExternalAgentGrant: vi.fn(),
  listExternalAgentGrants: vi.fn(),
  revokeExternalAgentGrant: vi.fn(),
  role: "admin" as "owner" | "admin" | "member" | "viewer",
}));

vi.mock("../../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
  isApprovedNeonOAuthClientId: mocks.isApprovedNeonOAuthClientId,
}));
vi.mock("../../../../../src/db/external-agent-grants.js", () => ({
  createExternalAgentGrant: mocks.createExternalAgentGrant,
  listExternalAgentGrants: mocks.listExternalAgentGrants,
  EXTERNAL_AGENT_CAPABILITIES: ["project.read", "task.read", "artifact.read", "patch.submit", "project.control", "nova.chat"],
}));
vi.mock("../../../../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError: class WorkspaceAccessError extends Error {},
}));
vi.mock("../../../../../src/web/tenant-context.js", () => ({
  TenantSelectionError: class TenantSelectionError extends Error { code = "invalid_tenant"; },
}));

import { GET, POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const userSubject = "verified-user";
const origin = "https://apprentice.example";
const endpoint = `${origin}/api/workspaces/${workspaceId}/external-agent-grants`;
const context = { params: Promise.resolve({ workspaceId }) };

function request(method: "GET" | "POST", body?: unknown, headers: Record<string, string> = {}) {
  return new Request(endpoint, {
    method,
    headers: {
      origin,
      "content-type": "application/json",
      "x-engineering-director-tenant": tenantId,
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("external-agent grant management API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = "admin";
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.isApprovedNeonOAuthClientId.mockReturnValue(true);
    mocks.createExternalAgentGrant.mockResolvedValue({ grantId: "30000000-0000-4000-8000-000000000003" });
    mocks.listExternalAgentGrants.mockResolvedValue([]);
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown, access: unknown) => Promise<unknown>) =>
        work({ query: vi.fn() }, { tenantId, workspaceId, role: mocks.role }),
    );
  });

  it("allows an owner or admin to grant only an approved client", async () => {
    const response = await POST(request("POST", {
      oauthClientId: "approved-client",
      capabilities: ["project.read", "artifact.read"],
      expiresInMs: 60_000,
    }), context);
    expect(response.status).toBe(201);
    expect(mocks.createExternalAgentGrant).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      tenantId, workspaceId, actorSubject: userSubject, oauthClientId: "approved-client",
      capabilities: ["project.read", "artifact.read"], expiresInMs: 60_000,
    }));
  });


  it("allows a workspace owner or admin to grant the dedicated Nova chat capability", async () => {
    const response = await POST(request("POST", {
      oauthClientId: "approved-chatgpt-client",
      capabilities: ["nova.chat"],
      expiresInMs: 60_000,
    }), context);
    expect(response.status).toBe(201);
    expect(mocks.createExternalAgentGrant).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      oauthClientId: "approved-chatgpt-client",
      capabilities: ["nova.chat"],
    }));
  });

  it("denies members and viewers before creating a grant", async () => {
    mocks.role = "viewer";
    const response = await POST(request("POST", {
      oauthClientId: "approved-client", capabilities: ["project.read"],
    }), context);
    expect(response.status).toBe(403);
    expect(mocks.createExternalAgentGrant).not.toHaveBeenCalled();
  });

  it("rejects OAuth clients attempting to approve grants", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject, oauthClientId: "approved-client" });
    const response = await POST(request("POST", {
      oauthClientId: "another-client", capabilities: ["project.read"],
    }), context);
    expect(response.status).toBe(403);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("rejects client IDs not approved by deployment configuration", async () => {
    mocks.isApprovedNeonOAuthClientId.mockReturnValue(false);
    const response = await POST(request("POST", {
      oauthClientId: "unknown-client", capabilities: ["project.read"],
    }), context);
    expect(response.status).toBe(400);
    expect(mocks.createExternalAgentGrant).not.toHaveBeenCalled();
  });

  it("lists only the authenticated user's own grants", async () => {
    const response = await GET(request("GET"), context);
    expect(response.status).toBe(200);
    expect(mocks.listExternalAgentGrants).toHaveBeenCalledWith(expect.anything(), {
      tenantId, workspaceId, actorSubject: userSubject,
    });
  });
});
