import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createProjectArtifactObjectKey,
  ProjectArtifactManifestSchema,
  validateProjectArtifactManifest,
} from "./project-artifact-contract.js";

const ids = {
  tenantId: "11000000-0000-4000-8000-000000000001",
  workspaceId: "22000000-0000-4000-8000-000000000002",
  orchestrationId: "33000000-0000-4000-8000-000000000003",
  artifactId: "44000000-0000-4000-8000-000000000004",
};
const bytes = Buffer.from("verified deliverable");
const digest = createHash("sha256").update(bytes).digest("hex");
const timestamp = "2026-12-29T20:00:00.000Z";

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    ...ids,
    taskId: null,
    artifactName: "windows-build",
    version: 1,
    filename: "game.zip",
    mediaType: "application/zip",
    byteSize: bytes.byteLength,
    sha256: digest,
    storage: {
      provider: "neon_object_storage",
      bucket: "engineering-workspaces",
      objectKey: createProjectArtifactObjectKey({ ...ids, version: 1, sha256: digest }),
    },
    sourceCommit: "a".repeat(40),
    sourceSnapshotSha256: "b".repeat(64),
    producingLane: "local-worker",
    validation: [{
      checkId: "package-integrity",
      name: "Package SHA-256 verification",
      status: "passed",
      command: "sha256sum game.zip",
      exitCode: 0,
      verifier: "independent",
      observedAt: timestamp,
      logSha256: null,
    }],
    acceptanceStatus: "passed",
    acceptanceNote: null,
    acceptedBySubject: null,
    acceptedAt: null,
    createdAt: timestamp,
    ...overrides,
  };
}

describe("project artifact manifest contract", () => {
  it("accepts a scoped, content-addressed artifact with passing evidence", () => {
    expect(validateProjectArtifactManifest(manifest()).storage.objectKey).toContain(digest);
  });

  it("accepts explicit user-upload provenance without implying agent validation", () => {
    const uploaded = manifest({
      producingLane: "user-upload",
      sourceCommit: null,
      sourceSnapshotSha256: null,
      validation: [],
      acceptanceStatus: "pending",
    });
    expect(validateProjectArtifactManifest(uploaded).producingLane).toBe("user-upload");
  });

  it("derives object keys only from validated scope, identity, version, and digest", () => {
    expect(createProjectArtifactObjectKey({ ...ids, version: 2, sha256: digest })).toBe(
      `tenants/${ids.tenantId}/workspaces/${ids.workspaceId}/artifacts/${ids.orchestrationId}/${ids.artifactId}/v2/${digest}.artifact`,
    );
    expect(() => createProjectArtifactObjectKey({ ...ids, version: 0, sha256: digest })).toThrow();
    expect(() => createProjectArtifactObjectKey({ ...ids, version: 1, sha256: "../outside" })).toThrow();
  });

  it("rejects a storage key that attempts to escape the manifest scope", () => {
    const value = manifest();
    value.storage.objectKey = "tenants/other/private.key";
    expect(ProjectArtifactManifestSchema.safeParse(value).success).toBe(false);
  });

  it("rejects unsafe filenames and invalid media types", () => {
    for (const filename of ["../secret.env", "/etc/passwd", "folder\\file.exe", "bad\nname.exe"]) {
      expect(ProjectArtifactManifestSchema.safeParse(manifest({ filename })).success).toBe(false);
    }
    expect(ProjectArtifactManifestSchema.safeParse(manifest({ mediaType: "application/zip; charset=utf-8" })).success).toBe(false);
  });

  it("rejects mismatched content provenance and out-of-range artifact sizes", () => {
    expect(ProjectArtifactManifestSchema.safeParse(manifest({ sha256: "f".repeat(64) })).success).toBe(false);
    expect(ProjectArtifactManifestSchema.safeParse(manifest({ byteSize: 0 })).success).toBe(false);
    expect(ProjectArtifactManifestSchema.safeParse(manifest({ byteSize: 25_000_001 })).success).toBe(false);
  });

  it("does not infer acceptance from missing, skipped, failed, or unverified checks", () => {
    expect(ProjectArtifactManifestSchema.safeParse(manifest({ validation: [] })).success).toBe(false);
    const skipped = manifest({
      validation: [{ ...manifest().validation[0], status: "skipped", exitCode: null }],
    });
    expect(ProjectArtifactManifestSchema.safeParse(skipped).success).toBe(false);
    expect(ProjectArtifactManifestSchema.safeParse(manifest({
      validation: [{ ...manifest().validation[0], status: "failed", exitCode: 1 }],
    })).success).toBe(false);
  });

  it("requires explicit identity and a reason for user acceptance with exceptions", () => {
    expect(ProjectArtifactManifestSchema.safeParse(manifest({
      acceptanceStatus: "accepted_with_exception",
    })).success).toBe(false);
    expect(ProjectArtifactManifestSchema.safeParse(manifest({
      acceptanceStatus: "accepted_with_exception",
      acceptanceNote: "Known limitation accepted by the owner.",
      acceptedBySubject: "owner-subject",
      acceptedAt: timestamp,
    })).success).toBe(true);
  });

  it("rejects duplicate evidence identifiers and unknown manifest fields", () => {
    const base = manifest();
    expect(ProjectArtifactManifestSchema.safeParse({
      ...base,
      validation: [base.validation[0], base.validation[0]],
    }).success).toBe(false);
    expect(ProjectArtifactManifestSchema.safeParse({
      ...base,
      publicUrl: "https://example.invalid/file",
    }).success).toBe(false);
  });
});
