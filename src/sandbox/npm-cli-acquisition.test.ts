import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  acquireNpmCliArtifact,
  type NpmCliAcquisitionDependencies,
} from "./npm-cli-acquisition.js";

const version = "10.8.2";
const bytes = Buffer.from("verified npm cli archive");
const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const sha256 = createHash("sha256").update(bytes).digest("hex");
const metadata = {
  name: "npm" as const,
  version,
  nodeEngine: "^18.17.0 || >=20.5.0",
  tarballUrl: `https://registry.npmjs.org/npm/-/npm-${version}.tgz`,
  integrity,
};

function setup(options: {
  metadataVersion?: string;
  byteLength?: number;
  bytes?: Uint8Array;
  integrityAlgorithm?: "sha256" | "sha384" | "sha512";
} = {}) {
  const readMetadata = vi.fn(async () => ({
    ...metadata,
    version: options.metadataVersion ?? version,
  }));
  const download = vi.fn(async () => {
    const artifactBytes = options.bytes ?? bytes;
    return {
      bytes: artifactBytes,
      byteLength: options.byteLength ?? artifactBytes.byteLength,
      integrityAlgorithm: options.integrityAlgorithm ?? "sha512" as const,
    };
  });
  const dependencies: NpmCliAcquisitionDependencies = { readMetadata, download };
  return { dependencies, readMetadata, download };
}

describe("acquireNpmCliArtifact", () => {
  it("rejects non-exact npm versions before metadata lookup", async () => {
    const fixture = setup();
    await expect(acquireNpmCliArtifact("10.8", fixture.dependencies)).rejects.toThrow("exact major.minor.patch");
    expect(fixture.readMetadata).not.toHaveBeenCalled();
    expect(fixture.download).not.toHaveBeenCalled();
  });

  it("stops before download when cancellation arrives after metadata lookup", async () => {
    const controller = new AbortController();
    const fixture = setup();
    const dependencies: NpmCliAcquisitionDependencies = {
      readMetadata: async () => {
        controller.abort();
        return metadata;
      },
      download: fixture.download,
    };
    await expect(acquireNpmCliArtifact(version, dependencies, {
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(fixture.download).not.toHaveBeenCalled();
  });

  it("acquires the exact registry-selected tarball and independently verifies SRI", async () => {
    const fixture = setup();
    const controller = new AbortController();
    const result = await acquireNpmCliArtifact(version, fixture.dependencies, {
      signal: controller.signal,
    });

    expect(result).toMatchObject({
      name: "npm",
      version,
      nodeEngine: metadata.nodeEngine,
      tarballUrl: metadata.tarballUrl,
      integrity,
      integrityAlgorithm: "sha512",
      byteLength: bytes.byteLength,
      sha256,
    });
    expect(Buffer.from(result.bytes)).toEqual(bytes);
    expect(fixture.readMetadata).toHaveBeenCalledWith(version, { signal: controller.signal });
    expect(fixture.download).toHaveBeenCalledWith(metadata.tarballUrl, integrity, {
      signal: controller.signal,
    });
  });

  it("rejects registry metadata that returns a different version before downloading", async () => {
    const fixture = setup({ metadataVersion: "10.8.3" });
    await expect(acquireNpmCliArtifact(version, fixture.dependencies)).rejects.toThrow("does not match");
    expect(fixture.download).not.toHaveBeenCalled();
  });

  it("rejects downloader byte-count mismatches", async () => {
    const fixture = setup({ byteLength: bytes.byteLength + 1 });
    await expect(acquireNpmCliArtifact(version, fixture.dependencies)).rejects.toThrow("invalid artifact byte count");
  });

  it("rejects modified bytes even when the downloader reports success", async () => {
    const fixture = setup({ bytes: Buffer.from("modified bytes") });
    await expect(acquireNpmCliArtifact(version, fixture.dependencies)).rejects.toThrow("independent SRI verification");
  });

  it("rejects a downloader that reports a different integrity algorithm", async () => {
    const fixture = setup({ integrityAlgorithm: "sha384" });
    await expect(acquireNpmCliArtifact(version, fixture.dependencies)).rejects.toThrow("independent SRI verification");
  });

  it("does not read metadata or download when already cancelled", async () => {
    const fixture = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(acquireNpmCliArtifact(version, fixture.dependencies, {
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(fixture.readMetadata).not.toHaveBeenCalled();
    expect(fixture.download).not.toHaveBeenCalled();
  });
});
