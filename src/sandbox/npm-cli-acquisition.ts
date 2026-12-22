import { createHash } from "node:crypto";
import {
  fetchVerifiedNpmArtifact,
  type AcquiredNpmArtifact,
} from "./npm-acquisition.js";
import {
  MAX_NPM_ARTIFACT_BYTES,
  verifyNpmArtifactIntegrity,
} from "./npm-integrity.js";
import {
  fetchNpmCliRegistryMetadata,
  type NpmCliRegistryMetadata,
} from "./npm-cli-metadata.js";

export interface AcquiredNpmCliArtifact {
  name: "npm";
  version: string;
  nodeEngine: string;
  tarballUrl: string;
  integrity: string;
  integrityAlgorithm: "sha256" | "sha384" | "sha512";
  byteLength: number;
  sha256: string;
  bytes: Uint8Array;
}

export interface NpmCliAcquisitionDependencies {
  readMetadata(version: string, options?: { signal?: AbortSignal }): Promise<NpmCliRegistryMetadata>;
  download(
    url: string,
    integrity: string,
    options?: { signal?: AbortSignal },
  ): Promise<AcquiredNpmArtifact>;
}

export interface NpmCliAcquisitionOptions {
  signal?: AbortSignal;
}

/**
 * Acquires the exact npm CLI archive requested by the immutable packageManager
 * pin. Registry metadata determines the tarball URL and SRI; the caller cannot
 * supply either value. The returned bytes are for trusted staging only and
 * must be preflighted inside an isolated deny-network microVM before storage.
 */
export async function acquireNpmCliArtifact(
  requestedVersion: string,
  dependencies: NpmCliAcquisitionDependencies = {
    readMetadata: fetchNpmCliRegistryMetadata,
    download: fetchVerifiedNpmArtifact,
  },
  options: NpmCliAcquisitionOptions = {},
): Promise<AcquiredNpmCliArtifact> {
  if (!/^\\d+\\.\\d+\\.\\d+$/.test(requestedVersion)) {
    throw new Error("The npm CLI toolchain requires an exact major.minor.patch version.");
  }
  if (options.signal?.aborted) {
    const error = new Error("The npm CLI artifact acquisition was cancelled.");
    error.name = "AbortError";
    throw error;
  }

  const metadata = await dependencies.readMetadata(requestedVersion, {
    signal: options.signal,
  });
  if (metadata.version !== requestedVersion) {
    throw new Error("The npm CLI registry metadata version does not match the requested exact version.");
  }
  if (options.signal?.aborted) {
    const error = new Error("The npm CLI artifact acquisition was cancelled.");
    error.name = "AbortError";
    throw error;
  }

  const downloaded = await dependencies.download(
    metadata.tarballUrl,
    metadata.integrity,
    { signal: options.signal },
  );
  if (
    downloaded.byteLength !== downloaded.bytes.byteLength ||
    downloaded.byteLength <= 0 ||
    downloaded.byteLength > MAX_NPM_ARTIFACT_BYTES
  ) {
    throw new Error("The npm CLI downloader returned an invalid artifact byte count.");
  }

  if (options.signal?.aborted) {
    const error = new Error("The npm CLI artifact acquisition was cancelled.");
    error.name = "AbortError";
    throw error;
  }
  const verification = verifyNpmArtifactIntegrity(metadata.integrity, downloaded.bytes);
  if (
    verification.status !== "verified" ||
    verification.weak ||
    verification.algorithm === null ||
    verification.algorithm === "sha1" ||
    downloaded.integrityAlgorithm !== verification.algorithm
  ) {
    throw new Error("The npm CLI artifact failed independent SRI verification.");
  }

  return {
    name: "npm",
    version: metadata.version,
    nodeEngine: metadata.nodeEngine,
    tarballUrl: metadata.tarballUrl,
    integrity: metadata.integrity,
    integrityAlgorithm: verification.algorithm,
    byteLength: downloaded.bytes.byteLength,
    sha256: createHash("sha256").update(downloaded.bytes).digest("hex"),
    bytes: downloaded.bytes,
  };
}

export const defaultNpmCliAcquisitionDependencies: NpmCliAcquisitionDependencies = {
  readMetadata: fetchNpmCliRegistryMetadata,
  download: fetchVerifiedNpmArtifact,
};
