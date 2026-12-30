import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  listProjectRunArtifacts: vi.fn(),
  loadProjectArtifact: vi.fn(),
  uploadProjectArtifact: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  hasActiveExternalAgentGrant: vi.fn(),
}));

vi.mock("../../../../../../../src/db/external-agent-grants.js", () => ({ hasActiveExternalAgentGrant: mocks.hasActiveExternalAgentGrant }));
vi.mock("../../../../../../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError: class WorkspaceAccessError extends Error {},
}));
vi.mock("../../../../../../../src/auth/neon-managed-auth.js", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../../../../src/artifacts/project-artifact-service.js", () => ({
  listProjectRunArtifacts: mocks.listProjectRunArtifacts,
  loadProjectArtifact: mocks.loadProjectArtifact,
  uploadProjectArtifact: mocks.uploadProjectArtifact,
  ProjectArtifactForbiddenError: class ProjectArtifactForbiddenError extends Error {},
  ProjectArtifactNotFoundError: class ProjectArtifactNotFoundError extends Error {},
  ProjectArtifactStorageError: class ProjectArtifactStorageError extends Error {},
}));
vi.mock("../../../../../../../src/db/project-artifacts.js", () => ({
  ProjectArtifactRepositoryError: class ProjectArtifactRepositoryError extends Error {
    code = "invalid_input";
  },
}));

import { GET, POST } from "./route.js";

const tenantId = "11000000-0000-4000-8000-000000000001";
const workspaceId = "33000000-0000-4000-8000-000000000003";
const orchestrationId = "44000000-0000-4000-8000-000000000004";
const artifactId = "55000000-0000-4000-8000-000000000005";
const userSubject = "verified-user-subject";
const origin = "https://example.test";
const context = { params: Promise.resolve({ workspaceId, orchestrationId }) };
const manifest = {
  schemaVersion: 1,
  artifactId,
  tenantId,
  workspaceId,
  orchestrationId,
  taskId: null,
  artifactName: "android-build",
  version: 1,
  filename: "app.apk",
  mediaType: "application/vnd.android.package-archive",
  byteSize: 4,
  sha256: "a".repeat(64),
  storage: { provider: "neon_object_storage", bucket: "engineering-workspaces", objectKey: "private" },
  sourceCommit: null,
  sourceSnapshotSha256: null,
  producingLane: "apprentice",
  validation: [],
  acceptanceStatus: "pending",
  acceptanceNote: null,
  acceptedBySubject: null,
  acceptedAt: null,
  createdAt: "2026-12-29T12:00:00.000Z",
};

function request(url: string, init: RequestInit = {}) {
  return new Request(url, {
    ...init,
    headers: {
      authorization: "Bearer native-session-token",
      "x-engineering-director-tenant": tenantId,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

function uploadRequest(body: Uint8Array, metadata: unknown = {
  artifactName: "android-build",
  filename: "app.apk",
  mediaType: "application/vnd.android.package-archive",
}) {
  return request(`${origin}/api/workspaces/${workspaceId}/orchestrations/${orchestrationId}/artifacts`, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(body.byteLength),
      "x-apprentice-artifact-metadata": JSON.stringify(metadata),
    },
    body: new Uint8Array(body).buffer as ArrayBuffer,
  });
}

describe("project artifact API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown, access: unknown) => Promise<unknown>) =>
      work({ query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) }, { tenantId, workspaceId, userSubject, role: "viewer", status: "active" }),
    );
    mocks.listProjectRunArtifacts.mockResolvedValue([manifest]);
    mocks.loadProjectArtifact.mockResolvedValue({ manifest, body: Buffer.from([0x50,0x4b,0x03,0x04]) });
    mocks.uploadProjectArtifact.mockResolvedValue(manifest);
    mocks.hasActiveExternalAgentGrant.mockResolvedValue(true);
  });

  it("lists only the authenticated workspace's durable project artifacts", async () => {
    const response = await GET(request(`${origin}/api/artifacts`), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ artifacts: [manifest] });
    expect(mocks.listProjectRunArtifacts).toHaveBeenCalledWith(
      { tenantId, workspaceId, orchestrationId, userSubject },
      undefined,
      undefined,
    );
  });

  it("requires an explicit user-approved artifact-read grant for external OAuth clients", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({
      userSubject,
      oauthClientId: "approved-nova-client",
      oauthScopes: ["openid"],
    });
    mocks.hasActiveExternalAgentGrant.mockResolvedValue(false);
    mocks.listProjectRunArtifacts.mockImplementationOnce(async (_input: unknown, _dependencies: unknown, authorizeRead?: (client: unknown) => Promise<void>) => {
      await authorizeRead?.({ query: vi.fn() });
      return [manifest];
    });
    expect((await GET(request(`${origin}/api/artifacts`), context)).status).toBe(403);
    expect(mocks.listProjectRunArtifacts).toHaveBeenCalledOnce();

    mocks.hasActiveExternalAgentGrant.mockResolvedValue(true);
    mocks.listProjectRunArtifacts.mockImplementationOnce(async (_input: unknown, _dependencies: unknown, authorizeRead?: (client: unknown) => Promise<void>) => {
      await authorizeRead?.({ query: vi.fn() });
      return [manifest];
    });
    expect((await GET(request(`${origin}/api/artifacts`), context)).status).toBe(200);
  });

  it("checks the external artifact-read grant inside the download metadata transaction", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({
      userSubject,
      oauthClientId: "approved-nova-client",
      oauthScopes: ["openid"],
    });
    mocks.hasActiveExternalAgentGrant.mockResolvedValue(false);
    mocks.loadProjectArtifact.mockImplementationOnce(async (_input: unknown, _dependencies: unknown, authorizeRead?: (client: unknown) => Promise<void>) => {
      await authorizeRead?.({ query: vi.fn() });
      return { manifest, body: Buffer.from([0x50,0x4b,0x03,0x04]) };
    });
    const denied = await GET(request(`${origin}/api/artifacts?artifactId=${artifactId}`), context);
    expect(denied.status).toBe(403);

    mocks.hasActiveExternalAgentGrant.mockResolvedValue(true);
    mocks.loadProjectArtifact.mockImplementationOnce(async (_input: unknown, _dependencies: unknown, authorizeRead?: (client: unknown) => Promise<void>) => {
      await authorizeRead?.({ query: vi.fn() });
      return { manifest, body: Buffer.from([0x50,0x4b,0x03,0x04]) };
    });
    const allowed = await GET(request(`${origin}/api/artifacts?artifactId=${artifactId}`), context);
    expect(allowed.status).toBe(200);
  });

  it("does not expose the manual upload endpoint to external OAuth clients", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({
      userSubject,
      oauthClientId: "approved-nova-client",
    });
    const response = await POST(uploadRequest(new Uint8Array([1, 2, 3, 4])), context);
    expect(response.status).toBe(403);
    expect(mocks.uploadProjectArtifact).not.toHaveBeenCalled();
  });

  it("uploads bounded binary bytes with server-side metadata and returns the manifest", async () => {
    const bytes = new Uint8Array([0x50,0x4b,0x03,0x04]);
    const response = await POST(uploadRequest(bytes), context);
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ artifact: manifest });
    expect(mocks.uploadProjectArtifact).toHaveBeenCalledWith(expect.objectContaining({
      tenantId, workspaceId, orchestrationId, userSubject,
      artifactName: "android-build",
      filename: "app.apk",
      mediaType: "application/vnd.android.package-archive",
      body: expect.any(Buffer),
    }));
    const input = mocks.uploadProjectArtifact.mock.calls[0][0];
    expect(input.body.equals(Buffer.from(bytes))).toBe(true);
  });

  it("returns verified artifact bytes only as a no-store attachment", async () => {
    const response = await GET(
      request(`${origin}/api/artifacts?artifactId=${artifactId}`),
      context,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-apprentice-artifact-sha256")).toBe("a".repeat(64));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from([0x50,0x4b,0x03,0x04]));
    expect(mocks.loadProjectArtifact).toHaveBeenCalledWith(
      { tenantId, workspaceId, orchestrationId, artifactId, userSubject },
      undefined,
      undefined,
    );
  });

  it("rejects cross-origin cookie requests before authentication", async () => {
    const response = await GET(new Request(`${origin}/api/artifacts`, {
      headers: { origin: "https://attacker.example" },
    }), context);
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("rejects invalid route identifiers and missing tenant selection", async () => {
    expect((await GET(request(`${origin}/api/artifacts`), {
      params: Promise.resolve({ workspaceId: "bad", orchestrationId }),
    })).status).toBe(400);
    expect((await GET(request(`${origin}/api/artifacts`, {
      headers: { "x-engineering-director-tenant": "" },
    }), context)).status).toBe(409);
    expect(mocks.listProjectRunArtifacts).not.toHaveBeenCalled();
  });

  it("rejects an upload that exceeds the byte limit before reading the body", async () => {
    const response = await POST(request(`${origin}/api/artifacts`, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "content-length": "25000001",
        "x-apprentice-artifact-metadata": JSON.stringify({
          artifactName: "large",
          filename: "large.bin",
          mediaType: "application/octet-stream",
        }),
      },
      body: "x",
    }), context);
    expect(response.status).toBe(413);
    expect(mocks.uploadProjectArtifact).not.toHaveBeenCalled();
  });

  it("records manual uploads as user-upload rather than claiming an agent lane", async () => {
    const response = await POST(uploadRequest(new Uint8Array([0x50,0x4b,0x03,0x04])), context);
    expect(response.status).toBe(201);
    expect(mocks.uploadProjectArtifact).toHaveBeenCalledWith(expect.objectContaining({
      producingLane: "user-upload",
      validation: [],
      sourceCommit: null,
      sourceSnapshotSha256: null,
    }));
  });

  it("rejects caller-supplied provenance and validation claims", async () => {
    const response = await POST(uploadRequest(new Uint8Array([0x50,0x4b,0x03,0x04]), {
      artifactName: "android-build",
      filename: "app.apk",
      mediaType: "application/vnd.android.package-archive",
      producingLane: "nova-coding",
      validation: [{ checkId: "tests", status: "passed" }],
      sourceCommit: "a".repeat(40),
    }), context);
    expect(response.status).toBe(400);
    expect(mocks.uploadProjectArtifact).not.toHaveBeenCalled();
  });

  it("rejects malformed metadata and unsupported transport content types", async () => {
    const malformed = await POST(uploadRequest(new Uint8Array([1]), "{"), context);
    expect(malformed.status).toBe(400);
    const unsupported = await POST(request(`${origin}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "2" },
      body: "{}",
    }), context);
    expect(unsupported.status).toBe(415);
    expect(mocks.uploadProjectArtifact).not.toHaveBeenCalled();
  });
});
