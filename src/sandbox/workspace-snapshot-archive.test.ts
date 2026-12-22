import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  createWorkspaceSnapshotArchive,
  decodeWorkspaceSnapshotArchive,
  WorkspaceSnapshotArchiveError,
} from "./workspace-snapshot-archive.js";

const repository = "https://github.com/acme/engineering-director";
const commitSha = "a".repeat(40);

describe("workspace snapshot archive", () => {
  it("creates a deterministic compressed archive with a verifiable manifest", () => {
    const input = {
      repository,
      workspaceRevision: 12,
      sourceCommit: commitSha,
      files: [
        {
          path: "src/index.ts",
          content: "export const answer = 42;\n",
          baseline: {
            commitSha,
            sha256: "b".repeat(64),
            sizeBytes: 25,
          },
        },
        { path: "README.md", content: "# Example\n" },
      ],
    };

    const first = createWorkspaceSnapshotArchive(input);
    const second = createWorkspaceSnapshotArchive(input);
    expect(first.body.equals(second.body)).toBe(true);
    expect(first.archiveSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.manifestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.fileCount).toBe(2);
    expect(first.manifest.files.map((file) => file.path)).toEqual(["README.md", "src/index.ts"]);

    const decoded = decodeWorkspaceSnapshotArchive({
      body: first.body,
      expectedArchiveSha256: first.archiveSha256,
      expectedManifestSha256: first.manifestSha256,
      expectedRepository: repository,
    });
    expect(decoded.manifest.workspaceRevision).toBe(12);
    expect(decoded.manifest.sourceCommit).toBe(commitSha);
    expect(decoded.files).toHaveLength(2);
    expect(decoded.files[1].baseline?.commitSha).toBe(commitSha);
    expect(decoded.files[1].content).toBe("export const answer = 42;\n");
  });

  it("rejects path traversal, duplicate paths, and mixed source commits", () => {
    expect(() => createWorkspaceSnapshotArchive({
      repository,
      workspaceRevision: 1,
      files: [{ path: "../outside.txt", content: "no" }],
    })).toThrow(WorkspaceSnapshotArchiveError);

    expect(() => createWorkspaceSnapshotArchive({
      repository,
      workspaceRevision: 1,
      files: [
        { path: "README.md", content: "one" },
        { path: "README.md", content: "two" },
      ],
    })).toThrow("duplicate file paths");

    expect(() => createWorkspaceSnapshotArchive({
      repository,
      workspaceRevision: 1,
      files: [
        { path: "Readme.md", content: "one" },
        { path: "README.md", content: "two" },
      ],
    })).toThrow("case-insensitive filesystems");

    expect(() => createWorkspaceSnapshotArchive({
      repository,
      workspaceRevision: 1,
      sourceCommit: commitSha,
      files: [
        {
          path: "a.txt",
          content: "a",
          baseline: { commitSha, sha256: "b".repeat(64), sizeBytes: 1 },
        },
        {
          path: "b.txt",
          content: "b",
          baseline: { commitSha: "c".repeat(40), sha256: "d".repeat(64), sizeBytes: 1 },
        },
      ],
    })).toThrow("immutable source commit");
  });

  it("rejects file and aggregate size violations before producing an archive", () => {
    expect(() => createWorkspaceSnapshotArchive({
      repository,
      workspaceRevision: 1,
      files: [{ path: "large.txt", content: "x".repeat(100_001) }],
    })).toThrow("100 KB per-file limit");

    expect(() => createWorkspaceSnapshotArchive({
      repository,
      workspaceRevision: 1,
      files: Array.from({ length: 201 }, (_, index) => ({
        path: `file-${index}.txt`,
        content: "x".repeat(100_000),
      })),
    })).toThrow("20 MB snapshot limit");
  });

  it("rejects archive, manifest, and individual file integrity mismatches", () => {
    const archive = createWorkspaceSnapshotArchive({
      repository,
      workspaceRevision: 2,
      files: [{ path: "README.md", content: "original" }],
    });

    expect(() => decodeWorkspaceSnapshotArchive({
      body: archive.body,
      expectedArchiveSha256: "0".repeat(64),
      expectedManifestSha256: archive.manifestSha256,
      expectedRepository: repository,
    })).toThrow("archive integrity");

    expect(() => decodeWorkspaceSnapshotArchive({
      body: archive.body,
      expectedArchiveSha256: archive.archiveSha256,
      expectedManifestSha256: "0".repeat(64),
      expectedRepository: repository,
    })).toThrow("manifest failed its integrity");

    const tampered = Buffer.from(archive.body);
    tampered[tampered.length - 1] ^= 1;
    expect(() => decodeWorkspaceSnapshotArchive({
      body: tampered,
      expectedArchiveSha256: archive.archiveSha256,
      expectedManifestSha256: archive.manifestSha256,
      expectedRepository: repository,
    })).toThrow("archive integrity");
  });


  it("rejects an envelope whose file array exceeds the manifest file count", () => {
    const archive = createWorkspaceSnapshotArchive({
      repository,
      workspaceRevision: 2,
      files: [{ path: "README.md", content: "original" }],
    });
    const envelope = JSON.parse(gunzipSync(archive.body).toString("utf8")) as {
      files: unknown[];
    };
    envelope.files.push(envelope.files[0]);
    const body = gzipSync(Buffer.from(JSON.stringify(envelope), "utf8"), { mtime: 0 });
    const archiveSha256 = createHash("sha256").update(body).digest("hex");

    expect(() => decodeWorkspaceSnapshotArchive({
      body,
      expectedArchiveSha256: archiveSha256,
      expectedManifestSha256: archive.manifestSha256,
      expectedRepository: repository,
    })).toThrow("manifest is invalid");
  });

  it("rejects a snapshot belonging to a different repository", () => {
    const archive = createWorkspaceSnapshotArchive({
      repository,
      workspaceRevision: 2,
      files: [{ path: "README.md", content: "original" }],
    });
    expect(() => decodeWorkspaceSnapshotArchive({
      body: archive.body,
      expectedArchiveSha256: archive.archiveSha256,
      expectedManifestSha256: archive.manifestSha256,
      expectedRepository: "https://github.com/acme/other-project",
    })).toThrow("manifest is invalid");
  });
});
