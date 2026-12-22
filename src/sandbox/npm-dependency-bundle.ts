import { createHash } from "node:crypto";
import { validRange } from "semver";
import { readRepositoryFile } from "../github/github-readonly.js";
import { parseRepositoryTarget } from "../security/repository-target.js";
import {
  fetchVerifiedNpmArtifact,
  type AcquiredNpmArtifact,
} from "./npm-acquisition.js";
import {
  selectLockedNpmArtifact,
} from "./npm-artifact-selection.js";
import {
  MAX_NPM_ARTIFACT_BYTES,
  verifyNpmArtifactIntegrity,
} from "./npm-integrity.js";
import {
  fetchNpmCliRegistryMetadata,
  type NpmCliRegistryMetadata,
} from "./npm-cli-metadata.js";
import { validateNpmTarballUrl } from "./npm-acquisition.js";
import {
  createNpmInstallPlanFromSources,
  type NpmInstallPlanSource,
} from "./npm-install-plan-service.js";
import {
  MAX_NPM_INSTALL_PLAN_PACKAGES,
} from "./npm-install-plan.js";
import type { NpmTarballPreflightReport } from "./npm-tarball-preflight.js";

const PACKAGE_JSON_PATH = "package.json";
const PACKAGE_LOCK_PATH = "package-lock.json";

export const MAX_NPM_DEPENDENCY_BUNDLE_COMPRESSED_BYTES = 200 * 1024 * 1024;
export const MAX_NPM_DEPENDENCY_BUNDLE_EXPANDED_BYTES = 500 * 1024 * 1024;

export interface NpmDependencyBundleTransaction {
  /**
   * Transfers one verified artifact into an isolated disposable environment
   * and runs archive preflight there. The implementation must not parse
   * untrusted tarball bytes in the trusted Eve application process.
   */
  stageVerifiedArtifact(input: {
    packageKey: string;
    name: string;
    version: string;
    sha256: string;
    bytes: Uint8Array;
    hasInstallScript: boolean;
    signal?: AbortSignal;
  }): Promise<NpmTarballPreflightReport>;
  stageToolchainArtifact(input: {
    name: "npm";
    version: string;
    nodeEngine: string;
    tarballUrl: string;
    integrity: string;
    sha256: string;
    bytes: Uint8Array;
    signal?: AbortSignal;
  }): Promise<NpmTarballPreflightReport>;
  commit(): Promise<{
    bundleId: string;
    artifactCount: number;
    toolchainArtifactCount: number;
    compressedBytes: number;
    expandedBytes: number;
  }>;
  rollback(): Promise<void>;
}

export interface NpmDependencyBundleDependencies {
  readFile(repository: string, path: string, ref: string): Promise<NpmInstallPlanSource>;
  readNpmCliMetadata(
    version: string,
    options?: { signal?: AbortSignal },
  ): Promise<NpmCliRegistryMetadata>;
  download(
    resolvedUrl: string,
    integrity: string,
    options?: { signal?: AbortSignal },
  ): Promise<AcquiredNpmArtifact>;
  beginTransaction(input: {
    repository: string;
    commitSha: string;
    planId: string;
    packageJsonSha256: string;
    packageLockSha256: string;
    packageManager: string;
    nodeEngine: string | null;
    expectedPackageCount: number;
    expectedToolchainArtifactCount: 1;
    npmCliVersion: string;
    npmCliNodeEngine: string;
    npmCliTarballUrl: string;
    npmCliIntegrity: string;
    npmCliSha256: string;
    maxCompressedBytes: number;
    maxExpandedBytes: number;
    signal?: AbortSignal;
  }): Promise<NpmDependencyBundleTransaction>;
}

export interface NpmDependencyBundleOptions {
  signal?: AbortSignal;
  maxCompressedBytes?: number;
  maxExpandedBytes?: number;
}

export type NpmDependencyBundleResult =
  | {
      status: "acquired";
      repository: string;
      commitSha: string;
      planId: string;
      bundleId: string;
      packageCount: number;
      npmCliVersion: string;
      toolchainArtifactCount: 1;
      compressedBytes: number;
      expandedBytes: number;
      artifacts: Array<{
        packageKey: string;
        name: string;
        version: string;
        sha256: string;
        compressedBytes: number;
        expandedBytes: number;
        hasInstallScript: boolean;
      }>;
    }
  | {
      status: "no-dependencies";
      repository: string;
      commitSha: string;
      planId: null;
      packageCount: 0;
      compressedBytes: 0;
      expandedBytes: 0;
    }
  | {
      status: "blocked";
      repository: string;
      commitSha: string;
      planId: null;
      packageCount: 0;
      compressedBytes: 0;
      expandedBytes: 0;
      reason: string;
    };

function boundedBudget(
  name: string,
  requested: number | undefined,
  maximum: number,
): number {
  const value = requested ?? maximum;
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new Error(`${name} must be a positive integer no greater than ${maximum}.`);
  }
  return value;
}

function blocked(
  repository: string,
  commitSha: string,
  reason: string,
): NpmDependencyBundleResult {
  return {
    status: "blocked",
    repository,
    commitSha,
    planId: null,
    packageCount: 0,
    compressedBytes: 0,
    expandedBytes: 0,
    reason,
  };
}

function validatePreflightReport(
  report: NpmTarballPreflightReport,
  input: {
    name: string;
    version: string;
    sha256: string;
    compressedBytes: number;
  },
): void {
  if (
    report.sha256 !== input.sha256 ||
    report.compressedBytes !== input.compressedBytes ||
    report.packageName !== input.name ||
    report.packageVersion !== input.version ||
    !Number.isSafeInteger(report.expandedBytes) ||
    report.expandedBytes <= 0 ||
    report.expandedBytes > 100 * 1024 * 1024 ||
    !Number.isSafeInteger(report.expandedFileBytes) ||
    report.expandedFileBytes < 0 ||
    report.expandedFileBytes > report.expandedBytes ||
    !Number.isSafeInteger(report.entryCount) ||
    report.entryCount <= 0 ||
    report.entryCount > 10_000 ||
    !Number.isSafeInteger(report.fileCount) ||
    report.fileCount <= 0 ||
    !Number.isSafeInteger(report.directoryCount) ||
    report.directoryCount < 0 ||
    report.fileCount + report.directoryCount !== report.entryCount ||
    !Number.isSafeInteger(report.maxPathDepth) ||
    report.maxPathDepth <= 0 ||
    report.maxPathDepth > 64
  ) {
    throw new Error("The isolated archive preflight returned invalid or mismatched artifact metadata.");
  }
}

async function rollbackPreservingCause(
  transaction: NpmDependencyBundleTransaction,
  cause: unknown,
): Promise<never> {
  try {
    await transaction.rollback();
  } catch {
    throw new Error(
      "npm dependency bundle acquisition failed and the staged artifact transaction could not be rolled back.",
      { cause },
    );
  }
  throw cause;
}

/**
 * Acquires an entire immutable npm dependency graph sequentially. Each artifact
 * is downloaded and independently SRI-verified in trusted code, then transferred
 * to an injected isolated transaction for archive preflight and staging.
 *
 * This is an internal orchestration primitive, not an authorization mechanism.
 * The agent-facing acquisition tool wraps it in Eve's every-call human approval
 * policy and provides a transaction backed by a disposable deny-network VM.
 */
export async function acquireNpmDependencyBundle(
  input: { repository: string; commitSha: string; planId: string },
  dependencies: NpmDependencyBundleDependencies,
  options: NpmDependencyBundleOptions = {},
): Promise<NpmDependencyBundleResult> {
  if (!/^[a-f0-9]{40}$/i.test(input.commitSha)) {
    throw new Error("npm dependency acquisition requires a full 40-character commit SHA.");
  }
  if (!/^[a-f0-9]{64}$/i.test(input.planId)) {
    throw new Error("npm dependency acquisition requires a full SHA-256 plan identifier.");
  }

  const target = parseRepositoryTarget(input.repository);
  const commitSha = input.commitSha.toLowerCase();
  const maxCompressedBytes = boundedBudget(
    "maxCompressedBytes",
    options.maxCompressedBytes,
    MAX_NPM_DEPENDENCY_BUNDLE_COMPRESSED_BYTES,
  );
  const maxExpandedBytes = boundedBudget(
    "maxExpandedBytes",
    options.maxExpandedBytes,
    MAX_NPM_DEPENDENCY_BUNDLE_EXPANDED_BYTES,
  );

  let manifest: NpmInstallPlanSource;
  let lockfile: NpmInstallPlanSource;
  try {
    [manifest, lockfile] = await Promise.all([
      dependencies.readFile(target.canonical, PACKAGE_JSON_PATH, commitSha),
      dependencies.readFile(target.canonical, PACKAGE_LOCK_PATH, commitSha),
    ]);
  } catch {
    return blocked(
      target.canonical,
      commitSha,
      "The package manifest and lockfile could not both be read from the requested immutable commit.",
    );
  }

  const plan = createNpmInstallPlanFromSources(
    { repository: target.canonical, commitSha },
    { manifest, lockfile },
  );
  if (plan.status === "blocked") {
    return blocked(target.canonical, commitSha, plan.reason ?? "The immutable npm dependency plan is blocked.");
  }
  if (plan.status === "no-dependencies") {
    return {
      status: "no-dependencies",
      repository: target.canonical,
      commitSha,
      planId: null,
      packageCount: 0,
      compressedBytes: 0,
      expandedBytes: 0,
    };
  }
  if (!plan.requiresUserApproval) {
    return blocked(
      target.canonical,
      commitSha,
      "The immutable npm plan is not marked for explicit human approval.",
    );
  }
  if (plan.planId !== input.planId.toLowerCase()) {
    return blocked(
      target.canonical,
      commitSha,
      "The supplied plan identifier does not match the current immutable manifest and lockfile.",
    );
  }
  if (plan.lockfileVersion !== 3) {
    return blocked(
      target.canonical,
      commitSha,
      "Graph-wide offline acquisition currently supports npm lockfile v3 only.",
    );
  }
  if (
    plan.packageCount > MAX_NPM_INSTALL_PLAN_PACKAGES ||
    plan.packages.length !== plan.packageCount
  ) {
    return blocked(
      target.canonical,
      commitSha,
      "The immutable npm plan exceeds the supported package count or has an inconsistent package list.",
    );
  }

  const lockfileDigest = createHash("sha256").update(lockfile.content, "utf8").digest("hex");
  if (lockfileDigest !== plan.packageLockSha256) {
    return blocked(
      target.canonical,
      commitSha,
      "The lockfile bytes no longer match the immutable plan digest.",
    );
  }

  const npmVersionMatch = /^npm@(\\d+\\.\\d+\\.\\d+)(?:\\+.*)?$/.exec(plan.packageManager ?? "");
  if (!npmVersionMatch) {
    return blocked(target.canonical, commitSha, "The immutable npm plan does not pin an exact npm CLI version.");
  }
  const npmCliVersion = npmVersionMatch[1];
  let npmCliMetadata: NpmCliRegistryMetadata;
  let npmCliBytes: AcquiredNpmArtifact;
  try {
    npmCliMetadata = await dependencies.readNpmCliMetadata(npmCliVersion, {
      signal: options.signal,
    });
    const npmCliUrl = validateNpmTarballUrl(npmCliMetadata.tarballUrl);
    const integrityMetadata = verifyNpmArtifactIntegrity(
      npmCliMetadata.integrity,
      new Uint8Array([0]),
    );
    if (
      npmCliMetadata.name !== "npm" ||
      npmCliMetadata.version !== npmCliVersion ||
      !npmCliMetadata.nodeEngine ||
      validRange(npmCliMetadata.nodeEngine) === null ||
      npmCliUrl.pathname !== `/npm/-/npm-${npmCliVersion}.tgz` ||
      integrityMetadata.status === "missing" ||
      integrityMetadata.status === "malformed" ||
      integrityMetadata.algorithm === null ||
      integrityMetadata.weak
    ) {
      throw new Error("The npm CLI registry metadata did not pass exact identity, origin, engine, and integrity validation.");
    }
    npmCliBytes = await dependencies.download(
      npmCliMetadata.tarballUrl,
      npmCliMetadata.integrity,
      { signal: options.signal },
    );
    if (
      npmCliBytes.byteLength !== npmCliBytes.bytes.byteLength ||
      npmCliBytes.byteLength <= 0 ||
      npmCliBytes.byteLength > MAX_NPM_ARTIFACT_BYTES
    ) {
      throw new Error("The npm CLI downloader returned an invalid or oversized archive.");
    }
    const npmCliVerification = verifyNpmArtifactIntegrity(
      npmCliMetadata.integrity,
      npmCliBytes.bytes,
    );
    if (
      npmCliVerification.status !== "verified" ||
      npmCliVerification.weak ||
      npmCliVerification.algorithm === null ||
      npmCliVerification.algorithm === "sha1" ||
      npmCliBytes.integrityAlgorithm !== npmCliVerification.algorithm
    ) {
      throw new Error("The npm CLI archive failed independent SRI verification.");
    }
  } catch {
    return blocked(
      target.canonical,
      commitSha,
      "The exact npm CLI archive could not be resolved, downloaded, or independently verified.",
    );
  }

  const npmCliSha256 = createHash("sha256").update(npmCliBytes.bytes).digest("hex");
  if (npmCliBytes.byteLength > maxCompressedBytes) {
    return blocked(
      target.canonical,
      commitSha,
      "The npm CLI toolchain archive alone exceeds the aggregate compressed-byte budget.",
    );
  }

  const transaction = await dependencies.beginTransaction({
    repository: target.canonical,
    commitSha,
    planId: plan.planId!,
    packageJsonSha256: plan.packageJsonSha256,
    packageLockSha256: plan.packageLockSha256,
    packageManager: plan.packageManager!,
    nodeEngine: plan.nodeEngine,
    expectedPackageCount: plan.packageCount,
    expectedToolchainArtifactCount: 1,
    npmCliVersion,
    npmCliNodeEngine: npmCliMetadata.nodeEngine,
    npmCliTarballUrl: npmCliMetadata.tarballUrl,
    npmCliIntegrity: npmCliMetadata.integrity,
    npmCliSha256,
    maxCompressedBytes,
    maxExpandedBytes,
    signal: options.signal,
  });

  let committed = false;
  let totalCompressedBytes = npmCliBytes.byteLength;
  let totalExpandedBytes = 0;
  const artifacts: Extract<NpmDependencyBundleResult, { status: "acquired" }>["artifacts"] = [];

  try {
    if (options.signal?.aborted) {
      const error = new Error("npm dependency acquisition was cancelled.");
      error.name = "AbortError";
      throw error;
    }
    const npmCliPreflight = await transaction.stageToolchainArtifact({
      name: "npm",
      version: npmCliVersion,
      nodeEngine: npmCliMetadata.nodeEngine,
      tarballUrl: npmCliMetadata.tarballUrl,
      integrity: npmCliMetadata.integrity,
      sha256: npmCliSha256,
      bytes: npmCliBytes.bytes,
      signal: options.signal,
    });
    validatePreflightReport(npmCliPreflight, {
      name: "npm",
      version: npmCliVersion,
      sha256: npmCliSha256,
      compressedBytes: npmCliBytes.byteLength,
    });
    totalExpandedBytes = npmCliPreflight.expandedBytes;
    if (totalExpandedBytes > maxExpandedBytes) {
      throw new Error("The npm CLI toolchain archive alone exceeds the aggregate expanded-byte budget.");
    }

    for (const plannedPackage of plan.packages) {
      if (options.signal?.aborted) {
        const error = new Error("npm dependency acquisition was cancelled.");
        error.name = "AbortError";
        throw error;
      }

      const selected = selectLockedNpmArtifact(lockfile.content, plannedPackage.packageKey);
      if (
        selected.name !== plannedPackage.name ||
        selected.version !== plannedPackage.version
      ) {
        throw new Error("The selected lockfile package identity does not match the immutable plan.");
      }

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
        verification.algorithm === null ||
        downloaded.integrityAlgorithm !== verification.algorithm
      ) {
        throw new Error("The acquired npm artifact failed independent integrity verification.");
      }

      const sha256 = createHash("sha256").update(downloaded.bytes).digest("hex");
      const nextCompressedBytes = totalCompressedBytes + downloaded.byteLength;
      if (nextCompressedBytes > maxCompressedBytes) {
        throw new Error("The npm dependency bundle exceeds its aggregate compressed-byte budget.");
      }

      const preflight = await transaction.stageVerifiedArtifact({
        packageKey: selected.packageKey,
        name: selected.name,
        version: selected.version,
        sha256,
        bytes: downloaded.bytes,
        hasInstallScript: selected.hasInstallScript,
        signal: options.signal,
      });
      validatePreflightReport(preflight, {
        name: selected.name,
        version: selected.version,
        sha256,
        compressedBytes: downloaded.byteLength,
      });

      const nextExpandedBytes = totalExpandedBytes + preflight.expandedBytes;
      if (nextExpandedBytes > maxExpandedBytes) {
        throw new Error("The npm dependency bundle exceeds its aggregate expanded-byte budget.");
      }

      totalCompressedBytes = nextCompressedBytes;
      totalExpandedBytes = nextExpandedBytes;
      artifacts.push({
        packageKey: selected.packageKey,
        name: selected.name,
        version: selected.version,
        sha256,
        compressedBytes: downloaded.byteLength,
        expandedBytes: preflight.expandedBytes,
        hasInstallScript: selected.hasInstallScript,
      });
    }

    if (options.signal?.aborted) {
      const error = new Error("npm dependency acquisition was cancelled before commit.");
      error.name = "AbortError";
      throw error;
    }
    const receipt = await transaction.commit();
    committed = true;
    if (
      typeof receipt.bundleId !== "string" ||
      receipt.bundleId.length === 0 ||
      receipt.bundleId.length > 256 ||
      receipt.artifactCount !== artifacts.length ||
      receipt.toolchainArtifactCount !== 1 ||
      receipt.compressedBytes !== totalCompressedBytes ||
      receipt.expandedBytes !== totalExpandedBytes
    ) {
      throw new Error("The committed artifact transaction returned an inconsistent receipt.");
    }

    return {
      status: "acquired",
      repository: target.canonical,
      commitSha,
      planId: plan.planId!,
      bundleId: receipt.bundleId,
      packageCount: artifacts.length,
      npmCliVersion,
      toolchainArtifactCount: 1,
      compressedBytes: totalCompressedBytes,
      expandedBytes: totalExpandedBytes,
      artifacts,
    };
  } catch (error) {
    if (!committed) {
      return await rollbackPreservingCause(transaction, error);
    }
    throw error;
  }
}

export const defaultNpmDependencyBundleDependencies: Pick<
  NpmDependencyBundleDependencies,
  "readFile" | "readNpmCliMetadata" | "download"
> = {
  readFile: readRepositoryFile,
  readNpmCliMetadata: fetchNpmCliRegistryMetadata,
  download: fetchVerifiedNpmArtifact,
};
