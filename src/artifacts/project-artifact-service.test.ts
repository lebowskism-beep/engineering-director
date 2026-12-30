import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createProjectArtifactObjectKey,
  validateProjectArtifactManifest,
} from "./project-artifact-contract.js";
import {
  loadProjectArtifact,
  listProjectRunArtifacts,
  ProjectArtifactStorageError,
  uploadProjectArtifact,
  type ProjectArtifactServiceDependencies,
} from "./project-artifact-service.js";

const scope = {
  tenantId: "11000000-0000-4000-8000-000000000001",
  workspaceId: "33000000-0000-4000-8000-000000000003",
  orchestrationId: "44000000-0000-4000-8000-000000000004",
  userSubject: "owner-subject",
};
const artifactId = "55000000-0000-4000-8000-000000000005";
const body = Buffer.from([0x50,0x4b,0x03,0x04,0x00,0xff,0x80]);
const digest = createHash("sha256").update(body).digest("hex");
const key = createProjectArtifactObjectKey({
  tenantId: scope.tenantId,
  workspaceId: scope.workspaceId,
  orchestrationId: scope.orchestrationId,
  artifactId,
  version: 1,
  sha256: digest,
});
const manifest = validateProjectArtifactManifest({
  schemaVersion: 1,
  artifactId,
  tenantId: scope.tenantId,
  workspaceId: scope.workspaceId,
  orchestrationId: scope.orchestrationId,
  taskId: null,
  artifactName: "android-build",
  version: 1,
  filename: "app.apk",
  mediaType: "application/vnd.android.package-archive",
  byteSize: body.byteLength,
  sha256: digest,
  storage: { provider: "neon_object_storage", bucket: "engineering-workspaces", objectKey: key },
  sourceCommit: null,
  sourceSnapshotSha256: null,
  producingLane: "apprentice",
  validation: [],
  acceptanceStatus: "pending",
  acceptanceNote: null,
  acceptedBySubject: null,
  acceptedAt: null,
  createdAt: "2026-12-29T12:00:00.000Z",
});

function dependencies(overrides: Partial<ProjectArtifactServiceDependencies> = {}) {
  const storage = {
    putArtifact: vi.fn(async () => undefined),
    getArtifact: vi.fn(async () => ({
      body: Buffer.from(body),
      contentLength: body.byteLength,
      contentType: "application/vnd.android.package-archive",
      etag: '"artifact-etag"',
    })),
  };
  const repository = {
    reserve: vi.fn(async () => manifest),
    finalize: vi.fn(async () => undefined),
    list: vi.fn(async () => [manifest]),
    get: vi.fn(async () => manifest),
  };
  const withTransaction = vi.fn(async (_scope: unknown, work: (client: unknown) => Promise<unknown>) =>
    work({ query: vi.fn() }),
  );
  return {
    deps: {
      storage,
      repository,
      withTransaction,
      ...overrides,
    } as unknown as ProjectArtifactServiceDependencies,
    storage,
    repository,
    withTransaction,
  };
}

describe("project artifact service", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reserves, uploads binary bytes, verifies read-back, and finalizes the registry row", async () => {
    const { deps, storage, repository, withTransaction } = dependencies();
    const result = await uploadProjectArtifact({
      ...scope,
      body,
      artifactName: "android-build",
      filename: "app.apk",
      mediaType: "application/vnd.android.package-archive",
      producingLane: "apprentice",
      validation: [],
    }, deps);

    expect(result).toEqual(manifest);
    expect(repository.reserve).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      orchestrationId: scope.orchestrationId,
      taskId: null,
      byteSize: body.byteLength,
      sha256: digest,
      createdBySubject: scope.userSubject,
    }));
    expect(storage.putArtifact).toHaveBeenCalledWith({
      objectKey: key,
      body,
      sha256: digest,
      contentType: "application/vnd.android.package-archive",
      signal: undefined,
    });
    expect(storage.getArtifact).toHaveBeenCalledWith(key, undefined);
    expect(repository.finalize).toHaveBeenCalledWith(expect.anything(), {
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      artifactId,
      userSubject: scope.userSubject,
    });
    expect(withTransaction).toHaveBeenCalledTimes(3);
  });

  it("does not finalize an upload whose stored bytes fail read-back verification", async () => {
    const { deps, storage, repository } = dependencies();
    storage.getArtifact.mockResolvedValue({
      body: Buffer.from("tampered"),
      contentLength: 8,
      contentType: "application/vnd.android.package-archive",
      etag: '"tampered-etag"',
    });
    await expect(uploadProjectArtifact({
      ...scope,
      body,
      artifactName: "android-build",
      filename: "app.apk",
      mediaType: "application/vnd.android.package-archive",
      producingLane: "apprentice",
      validation: [],
    }, deps)).rejects.toBeInstanceOf(ProjectArtifactStorageError);
    expect(repository.finalize).not.toHaveBeenCalled();
  });

  it("rejects a declared media type that does not match the binary signature before reservation", async () => {
    const { deps, storage, repository } = dependencies();
    await expect(uploadProjectArtifact({
      ...scope,
      body,
      artifactName: "release",
      filename: "release.png",
      mediaType: "image/png",
      producingLane: "apprentice",
      validation: [],
    }, deps)).rejects.toThrow("do not match");
    expect(repository.reserve).not.toHaveBeenCalled();
    expect(storage.putArtifact).not.toHaveBeenCalled();
  });

  it("checks external-agent read authorization in the same transaction before listing metadata", async () => {
    const { deps, repository, withTransaction } = dependencies();
    const client = { query: vi.fn() };
    const order: string[] = [];
    withTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown) => Promise<unknown>) => work(client));
    const authorizeRead = vi.fn(async (authorizedClient: unknown) => {
      expect(authorizedClient).toBe(client);
      order.push("authorize");
    });
    repository.list.mockImplementation(async (repositoryClient?: unknown) => {
      expect(repositoryClient).toBe(client);
      order.push("list");
      return [manifest];
    });

    await expect(listProjectRunArtifacts(scope, deps, authorizeRead)).resolves.toEqual([manifest]);
    expect(authorizeRead).toHaveBeenCalledOnce();
    expect(order).toEqual(["authorize", "list"]);
  });

  it("does not read artifact metadata when the in-transaction grant check denies access", async () => {
    const { deps, repository } = dependencies();
    const denied = new Error("grant revoked");
    const authorizeRead = vi.fn(async () => { throw denied; });

    await expect(listProjectRunArtifacts(scope, deps, authorizeRead)).rejects.toBe(denied);
    expect(repository.list).not.toHaveBeenCalled();
  });

  it("checks external-agent read authorization in the same transaction before loading metadata", async () => {
    const { deps, repository, withTransaction } = dependencies();
    const client = { query: vi.fn() };
    const order: string[] = [];
    withTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown) => Promise<unknown>) => work(client));
    const authorizeRead = vi.fn(async (authorizedClient: unknown) => {
      expect(authorizedClient).toBe(client);
      order.push("authorize");
    });
    repository.get.mockImplementation(async (repositoryClient?: unknown) => {
      expect(repositoryClient).toBe(client);
      order.push("get");
      return manifest;
    });

    await expect(loadProjectArtifact({ ...scope, artifactId }, deps, authorizeRead))
      .resolves.toMatchObject({ manifest });
    expect(order).toEqual(["authorize", "get"]);
  });

  it("verifies artifact bytes again before authorized delivery", async () => {
    const { deps, storage } = dependencies();
    const result = await loadProjectArtifact({
      ...scope,
      artifactId,
    }, deps);
    expect(result.manifest).toEqual(manifest);
    expect(result.body.equals(body)).toBe(true);
    storage.getArtifact.mockResolvedValue({
      body: Buffer.from("tampered"),
      contentLength: 8,
      contentType: "application/vnd.android.package-archive",
      etag: '"tampered-etag"',
    });
    await expect(loadProjectArtifact({ ...scope, artifactId }, deps))
      .rejects.toThrow("delivery integrity verification");
  });
});
