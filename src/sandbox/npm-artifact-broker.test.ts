import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  acquireLockedNpmArtifact,
  type LockedNpmArtifactBrokerDependencies,
  type NpmLockfileSource,
} from "./npm-artifact-broker.js";

const repository = "example-owner/example-repo";
const commitSha = "a".repeat(40);
const packageKey = "node_modules/example";
const artifactBytes = Buffer.from("verified npm tarball bytes");
const integrity = "sha512-" + createHash("sha512").update(artifactBytes).digest("base64");
const resolvedUrl = "https://registry.npmjs.org/example/-/example-1.0.0.tgz";

function source(overrides: Partial<NpmLockfileSource> = {}): NpmLockfileSource {
  const content = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": {},
      [packageKey]: {
        name: "example",
        version: "1.0.0",
        resolved: resolvedUrl,
        integrity,
        hasInstallScript: true,
      },
    },
  });
  const result = {
    repository,
    path: "package-lock.json",
    ref: commitSha,
    sizeBytes: Buffer.byteLength(content),
    content,
    ...overrides,
  };
  return {
    ...result,
    sizeBytes: overrides.sizeBytes ?? Buffer.byteLength(result.content),
  };
}

function dependencies(
  sourceFile = source(),
  bytes: Uint8Array = artifactBytes,
): LockedNpmArtifactBrokerDependencies {
  return {
    readFile: vi.fn(async () => sourceFile),
    download: vi.fn(async () => ({
      bytes,
      byteLength: bytes.byteLength,
      integrityAlgorithm: "sha512" as const,
    })),
  };
}

describe("acquireLockedNpmArtifact", () => {
  it("reads the lockfile at the exact commit and derives URL/hash from its entry", async () => {
    const deps = dependencies();
    const controller = new AbortController();
    const result = await acquireLockedNpmArtifact(
      { repository, commitSha, packageKey },
      deps,
      { signal: controller.signal },
    );

    expect(deps.readFile).toHaveBeenCalledWith(repository, "package-lock.json", commitSha);
    expect(deps.download).toHaveBeenCalledWith(resolvedUrl, integrity, {
      signal: controller.signal,
    });
    expect(result).toMatchObject({
      repository,
      commitSha,
      lockfilePath: "package-lock.json",
      packageKey,
      name: "example",
      version: "1.0.0",
      sourceOrigin: "https://registry.npmjs.org",
      integrityAlgorithm: "sha512",
      hasInstallScript: true,
      byteLength: artifactBytes.byteLength,
      sha256: createHash("sha256").update(artifactBytes).digest("hex"),
    });
    expect(result.bytes).toEqual(artifactBytes);
    expect(result).not.toHaveProperty("resolvedUrl");
    expect(result).not.toHaveProperty("integrity");
  });

  it("requires a full immutable commit SHA before reading GitHub", async () => {
    const deps = dependencies();
    await expect(acquireLockedNpmArtifact(
      { repository, commitSha: "main", packageKey },
      deps,
    )).rejects.toThrow("full 40-character commit SHA");
    expect(deps.readFile).not.toHaveBeenCalled();
    expect(deps.download).not.toHaveBeenCalled();
  });

  it("rejects a source whose repository, path, or ref does not match", async () => {
    for (const overrides of [
      { repository: "other/repository" },
      { path: "other-lockfile.json" },
      { ref: "b".repeat(40) },
    ]) {
      const deps = dependencies(source(overrides));
      await expect(acquireLockedNpmArtifact(
        { repository, commitSha, packageKey },
        deps,
      )).rejects.toThrow("requested immutable commit");
      expect(deps.download).not.toHaveBeenCalled();
    }
  });

  it("rejects inconsistent lockfile size metadata before downloading", async () => {
    const valid = source();
    const deps = dependencies({ ...valid, sizeBytes: valid.sizeBytes + 1 });
    await expect(acquireLockedNpmArtifact(
      { repository, commitSha, packageKey },
      deps,
    )).rejects.toThrow("size metadata did not match");
    expect(deps.download).not.toHaveBeenCalled();
  });

  it("does not download when the selected lockfile entry is missing or unsafe", async () => {
    const deps = dependencies(source({
      content: JSON.stringify({ lockfileVersion: 3, packages: { "": {} } }),
    }));
    await expect(acquireLockedNpmArtifact(
      { repository, commitSha, packageKey },
      deps,
    )).rejects.toThrow("not present");
    expect(deps.download).not.toHaveBeenCalled();
  });

  it("independently verifies returned bytes instead of trusting the downloader result", async () => {
    const modified = Buffer.from("modified artifact bytes");
    const deps = dependencies(source(), modified);
    await expect(acquireLockedNpmArtifact(
      { repository, commitSha, packageKey },
      deps,
    )).rejects.toThrow("independent integrity verification");
  });

  it("rejects inconsistent downloader byte counts", async () => {
    const deps = dependencies();
    vi.mocked(deps.download).mockResolvedValue({
      bytes: artifactBytes,
      byteLength: artifactBytes.byteLength + 1,
      integrityAlgorithm: "sha512",
    });
    await expect(acquireLockedNpmArtifact(
      { repository, commitSha, packageKey },
      deps,
    )).rejects.toThrow("invalid or oversized artifact buffer");
  });

  it("rejects malformed lockfile content before downloading", async () => {
    const deps = dependencies(source({ content: "not json" }));
    await expect(acquireLockedNpmArtifact(
      { repository, commitSha, packageKey },
      deps,
    )).rejects.toThrow("valid JSON");
    expect(deps.download).not.toHaveBeenCalled();
  });
});
