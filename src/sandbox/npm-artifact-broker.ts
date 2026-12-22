import { createHash } from "node:crypto";
import { readRepositoryFile } from "../github/github-readonly.js";
import { parseRepositoryTarget } from "../security/repository-target.js";
import { MAX_NPM_ARTIFACT_BYTES, verifyNpmArtifactIntegrity } from "./npm-integrity.js";
import { fetchVerifiedNpmArtifact, type AcquiredNpmArtifact } from "./npm-acquisition.js";
import { selectLockedNpmArtifact } from "./npm-artifact-selection.js";
import { validateWorkspaceText } from "./workspace-path.js";

const LOCKFILE_PATH = "package-lock.json";

export interface NpmLockfileSource {
  repository: string;
  path: string;
  ref: string | null;
  sizeBytes: number;
  content: string;
}

export interface LockedNpmArtifactBrokerInput {
  repository: string;
  commitSha: string;
  packageKey: string;
}

export interface LockedNpmArtifactBrokerDependencies {
  readFile(repository: string, path: string, ref: string): Promise<NpmLockfileSource>;
  download(
    resolvedUrl: string,
    integrity: string,
    options?: { signal?: AbortSignal },
  ): Promise<AcquiredNpmArtifact>;
}

export interface AcquiredLockedNpmArtifact {
  repository: string;
  commitSha: string;
  lockfilePath: string;
  packageKey: string;
  name: string;
  version: string;
  sourceOrigin: string;
  integrityAlgorithm: "sha256" | "sha384" | "sha512";
  hasInstallScript: boolean;
  byteLength: number;
  sha256: string;
  bytes: Uint8Array;
}

/**
 * Reads the authoritative npm lockfile at an immutable commit, selects one
 * locked package, downloads it from the fixed registry, and independently
 * verifies the returned bytes. The result is for trusted server-side use only.
 */
export async function acquireLockedNpmArtifact(
  input: LockedNpmArtifactBrokerInput,
  dependencies: LockedNpmArtifactBrokerDependencies,
  options: { signal?: AbortSignal } = {},
): Promise<AcquiredLockedNpmArtifact> {
  if (!/^[a-f0-9]{40}$/i.test(input.commitSha)) {
    throw new Error("npm artifact acquisition requires a full 40-character commit SHA.");
  }

  const target = parseRepositoryTarget(input.repository);
  const commitSha = input.commitSha.toLowerCase();
  const source = await dependencies.readFile(target.canonical, LOCKFILE_PATH, commitSha);

  if (
    source.repository !== target.canonical ||
    source.path !== LOCKFILE_PATH ||
    source.ref?.toLowerCase() !== commitSha
  ) {
    throw new Error("GitHub did not return the package lockfile from the requested immutable commit.");
  }
  const lockfileSizeBytes = validateWorkspaceText(source.content);
  if (source.sizeBytes !== lockfileSizeBytes) {
    throw new Error("GitHub lockfile size metadata did not match the returned content.");
  }

  const selected = selectLockedNpmArtifact(source.content, input.packageKey);
  const downloaded = await dependencies.download(
    selected.resolvedUrl,
    selected.integrity,
    { signal: options.signal },
  );

  if (
    downloaded.byteLength !== downloaded.bytes.byteLength ||
    downloaded.byteLength === 0 ||
    downloaded.byteLength > MAX_NPM_ARTIFACT_BYTES
  ) {
    throw new Error("The npm downloader returned an invalid or oversized artifact buffer.");
  }

  const verification = verifyNpmArtifactIntegrity(selected.integrity, downloaded.bytes);
  if (
    verification.status !== "verified" ||
    verification.weak ||
    verification.algorithm === null
  ) {
    throw new Error("The acquired npm artifact failed independent integrity verification.");
  }
  if (verification.algorithm === "sha1") {
    throw new Error("SHA-1-only package integrity is too weak for trusted acquisition.");
  }

  const sourceOrigin = new URL(selected.resolvedUrl).origin;
  return {
    repository: target.canonical,
    commitSha,
    lockfilePath: LOCKFILE_PATH,
    packageKey: selected.packageKey,
    name: selected.name,
    version: selected.version,
    sourceOrigin,
    integrityAlgorithm: verification.algorithm,
    hasInstallScript: selected.hasInstallScript,
    byteLength: downloaded.bytes.byteLength,
    sha256: createHash("sha256").update(downloaded.bytes).digest("hex"),
    bytes: downloaded.bytes,
  };
}

export const defaultNpmArtifactBrokerDependencies: LockedNpmArtifactBrokerDependencies = {
  readFile: readRepositoryFile,
  download: fetchVerifiedNpmArtifact,
};
