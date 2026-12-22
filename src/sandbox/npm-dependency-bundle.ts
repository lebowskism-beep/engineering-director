import { createHash } from "node:crypto";
import { validRange } from "semver";
import { readRepositoryFile } from "../github/github-readonly.js";
import { parseRepositoryTarget } from "../security/repository-target.js";
import {
  fetchVerifiedNpmArtifact,
  validateNpmTarballUrl,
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
  createNpmInstallPlanFromSources,
  type NpmInstallPlanSource,
} from "./npm-install-plan-service.js";
import {
  MAX_NPM_INSTALL_PLAN_PACKAGES,
} from "./npm-install-plan.js";
import {
  acquireNpmCliArtifact,
  defaultNpmCliAcquisitionDependencies,
  type AcquiredNpmCliArtifact,
} from "./npm-cli-acquisition.js";
import type { NpmCliExtractionReport } from "./npm-cli-extract-runner.mjs";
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
  stageVerifiedNpmCliArtifact(input: AcquiredNpmCliArtifact & { signal?: AbortSignal }): Promise<NpmCliExtractionReport>;
  stageVerifiedArtifact(input: {
    packageKey: string;
    name: string;
    version: string;
    sha256: string;
    bytes: Uint8Array;
    hasInstallScript: boolean;
    signal?: AbortSignal;
  }): Promise<NpmTarballPreflightReport>;
  commit(): Promise<{
    bundleId: string;
    artifactCount: number;
    compressedBytes: number;
    expandedBytes: number;
    npmCli: {
      version: string;
      nodeEngine: string;
      sha256: string;
      compressedBytes: number;
      expandedBytes: number;
    };
  }>;
  rollback(): Promise<void>;
}

export interface NpmDependencyBundleDependencies {
  readFile(repository: string, path: string, ref: string): Promise<NpmInstallPlanSource>;
  download(
    resolvedUrl: string,
    integrity: string,
    options?: { signal?: AbortSignal },
  ): Promise<AcquiredNpmArtifact>;
  acquireNpmCli(
    version: string,
    options?: { signal?: AbortSignal },
  ): Promise<AcquiredNpmCliArtifact>;
  beginTransaction(input: {
    repository: string;
    commitSha: string;
    planId: string;
    packageJsonSha256: string;
    packageLockSha256: string;
    packageManager: string;
    nodeEngine: string | null;
    expectedPackageCount: number;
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
      compressedBytes: number;
      expandedBytes: number;
      npmCli: {
        version: string;
        nodeEngine: string;
        sha256: string;
        compressedBytes: number;
        expandedBytes: number;
      };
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

function validNpmCliEngine(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 256 &&
    value.split("").every((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    }) && validRange(value) !== null;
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
 * Acquires the exact npm CLI selected by packageManager and the entire immutable
 * npm dependency graph sequentially. Every archive is downloaded and independently
 * SRI-verified in trusted code, then transferred to an isolated transaction for
 * safe extraction preflight and immutable snapshot staging.
 *
 * This is an internal orchestration primitive, not an agent tool or approval
 * mechanism. A future model-facing tool must wrap it in Eve's every-call
 * human approval policy and provide a transaction backed by a disposable VM.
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

  const transaction = await dependencies.beginTransaction({
    repository: target.canonical,
    commitSha,
    planId: plan.planId!,
    packageJsonSha256: plan.packageJsonSha256,
    packageLockSha256: plan.packageLockSha256,
    packageManager: plan.packageManager!,
    nodeEngine: plan.nodeEngine,
    expectedPackageCount: plan.packageCount,
    maxCompressedBytes,
    maxExpandedBytes,
    signal: options.signal,
  });

  let committed = false;
  let totalCompressedBytes = 0;
  let totalExpandedBytes = 0;
  const artifacts: Extract<NpmDependencyBundleResult, { status: "acquired" }>["artifacts"] = [];
  let acquiredNpmCli: AcquiredNpmCliArtifact | undefined;
  let npmCliReport: NpmCliExtractionReport | undefined;

  try {
    const expectedNpmVersion = plan.packageManager!.split("@")[1]!.split("+")[0]!;
    acquiredNpmCli = await dependencies.acquireNpmCli(expectedNpmVersion, {
      signal: options.signal,
    });
    const expectedNpmTarballUrl = `https://registry.npmjs.org/npm/-/npm-${expectedNpmVersion}.tgz`;
    const verifiedNpmCliIntegrity = verifyNpmArtifactIntegrity(
      acquiredNpmCli.integrity,
      acquiredNpmCli.bytes,
    );
    if (
      acquiredNpmCli.version !== expectedNpmVersion ||
      acquiredNpmCli.name !== "npm" ||
      acquiredNpmCli.byteLength !== acquiredNpmCli.bytes.byteLength ||
      acquiredNpmCli.byteLength <= 0 ||
      acquiredNpmCli.byteLength > 50 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(acquiredNpmCli.sha256) ||
      createHash("sha256").update(acquiredNpmCli.bytes).digest("hex") !== acquiredNpmCli.sha256 ||
      validateNpmTarballUrl(acquiredNpmCli.tarballUrl).href !== expectedNpmTarballUrl ||
      verifiedNpmCliIntegrity.status !== "verified" ||
      verifiedNpmCliIntegrity.weak ||
      verifiedNpmCliIntegrity.algorithm !== acquiredNpmCli.integrityAlgorithm ||
      !validNpmCliEngine(acquiredNpmCli.nodeEngine)
    ) {
      throw new Error("The acquired npm CLI toolchain does not match the exact packageManager pin or its integrity metadata.");
    }
    npmCliReport = await transaction.stageVerifiedNpmCliArtifact({
      ...acquiredNpmCli,
      signal: options.signal,
    });
    if (
      npmCliReport.name !== "npm" ||
      npmCliReport.version !== acquiredNpmCli.version ||
      npmCliReport.nodeEngine !== acquiredNpmCli.nodeEngine ||
      npmCliReport.archiveSha256 !== acquiredNpmCli.sha256 ||
      npmCliReport.compressedBytes !== acquiredNpmCli.byteLength ||
      !Number.isSafeInteger(npmCliReport.expandedBytes) ||
      npmCliReport.expandedBytes <= 0 ||
      npmCliReport.expandedBytes > 100 * 1024 * 1024 ||
      !Number.isSafeInteger(npmCliReport.expandedFileBytes) ||
      npmCliReport.expandedFileBytes < 0 ||
      npmCliReport.expandedFileBytes > npmCliReport.expandedBytes ||
      !Number.isSafeInteger(npmCliReport.entryCount) ||
      npmCliReport.entryCount <= 0 ||
      npmCliReport.entryCount > 10_000 ||
      !Number.isSafeInteger(npmCliReport.fileCount) ||
      npmCliReport.fileCount <= 0 ||
      !Number.isSafeInteger(npmCliReport.directoryCount) ||
      npmCliReport.directoryCount < 0 ||
      npmCliReport.fileCount + npmCliReport.directoryCount !== npmCliReport.entryCount ||
      npmCliReport.cliPath !== "/tmp/engineering-director-npm-cli/bin/npm-cli.js"
    ) {
      throw new Error("The isolated npm CLI extraction preflight returned invalid or mismatched metadata.");
    }
    totalCompressedBytes = acquiredNpmCli.byteLength;
    totalExpandedBytes = npmCliReport.expandedBytes;
    if (totalCompressedBytes > maxCompressedBytes) {
      throw new Error("The npm dependency bundle exceeds its aggregate compressed-byte budget.");
    }
    if (totalExpandedBytes > maxExpandedBytes) {
      throw new Error("The npm dependency bundle exceeds its aggregate expanded-byte budget.");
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
      receipt.compressedBytes !== totalCompressedBytes ||
      receipt.expandedBytes !== totalExpandedBytes ||
      !acquiredNpmCli ||
      !npmCliReport ||
      receipt.npmCli.sha256 !== acquiredNpmCli.sha256 ||
      receipt.npmCli.version !== acquiredNpmCli.version ||
      receipt.npmCli.nodeEngine !== acquiredNpmCli.nodeEngine ||
      receipt.npmCli.compressedBytes !== acquiredNpmCli.byteLength ||
      receipt.npmCli.expandedBytes !== npmCliReport.expandedBytes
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
      compressedBytes: totalCompressedBytes,
      expandedBytes: totalExpandedBytes,
      npmCli: {
        version: acquiredNpmCli!.version,
        nodeEngine: acquiredNpmCli!.nodeEngine,
        sha256: acquiredNpmCli!.sha256,
        compressedBytes: acquiredNpmCli!.byteLength,
        expandedBytes: npmCliReport!.expandedBytes,
      },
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
  "readFile" | "download" | "acquireNpmCli"
> = {
  readFile: readRepositoryFile,
  download: fetchVerifiedNpmArtifact,
  acquireNpmCli: (version, options) =>
    acquireNpmCliArtifact(version, defaultNpmCliAcquisitionDependencies, options),
};
