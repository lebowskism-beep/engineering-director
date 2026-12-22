import { createHash } from "node:crypto";
import { validRange } from "semver";
import { Sandbox } from "@vercel/sandbox";
import { loadNpmPreflightRuntimeFiles } from "./npm-preflight-runtime.js";
import {
  MAX_NPM_ARTIFACT_BYTES,
  verifyNpmArtifactIntegrity,
} from "./npm-integrity.js";
import { validateNpmTarballUrl } from "./npm-acquisition.js";
import {
  MAX_NPM_DEPENDENCY_BUNDLE_COMPRESSED_BYTES,
  MAX_NPM_DEPENDENCY_BUNDLE_EXPANDED_BYTES,
  defaultNpmDependencyBundleDependencies,
  type NpmDependencyBundleDependencies,
  type NpmDependencyBundleTransaction,
} from "./npm-dependency-bundle.js";
import type { NpmTarballPreflightReport } from "./npm-tarball-preflight.js";

const SANDBOX_PROJECT_ROOT = "/vercel/sandbox/project";
const SANDBOX_ARTIFACT_DIRECTORY = ".engineering-director/artifacts";
const SANDBOX_BUNDLE_MANIFEST = ".engineering-director/bundle-manifest.json";
const SANDBOX_SESSION_TIMEOUT_MS = 10 * 60 * 1000;
const ARCHIVE_PREFLIGHT_TIMEOUT_MS = 30_000;
const MAX_PREFLIGHT_OUTPUT_BYTES = 16 * 1024;

export interface VercelNpmBundleTransactionOptions {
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
}

export interface VercelNpmBundleTransactionHandle {
  transaction: NpmDependencyBundleTransaction;
}

export interface VercelNpmSandboxCommandResult {
  exitCode: number;
  stdout(): Promise<string>;
  stderr(): Promise<string>;
}

export interface VercelNpmSandbox {
  mkDir(path: string): Promise<void>;
  writeFiles(files: Array<{ path: string; content: Buffer }>): Promise<void>;
  runCommand(options: {
    cmd: string;
    args: string[];
    cwd: string;
    timeoutMs: number;
  }): Promise<VercelNpmSandboxCommandResult>;
  snapshot(): Promise<{ snapshotId: string }>;
  stop(): Promise<unknown>;
}

export interface VercelNpmBundleTransactionDependencies {
  createSandbox(): Promise<VercelNpmSandbox>;
  loadRuntimeFiles(): Promise<Array<{ path: string; content: Buffer }>>;
}

interface StagedArtifact {
  packageKey: string;
  name: string;
  version: string;
  sha256: string;
  compressedBytes: number;
  expandedBytes: number;
  expandedFileBytes: number;
  entryCount: number;
  fileCount: number;
  directoryCount: number;
  maxPathDepth: number;
  hasInstallScript: boolean;
}

interface StagedToolchainArtifact {
  name: "npm";
  version: string;
  nodeEngine: string;
  tarballUrl: string;
  integrity: string;
  sha256: string;
  compressedBytes: number;
  expandedBytes: number;
  expandedFileBytes: number;
  entryCount: number;
  fileCount: number;
  directoryCount: number;
  maxPathDepth: number;
}

function parsePreflightReport(output: string): NpmTarballPreflightReport {
  if (Buffer.byteLength(output, "utf8") > MAX_PREFLIGHT_OUTPUT_BYTES) {
    throw new Error("The isolated archive preflight output exceeded its 16 KiB limit.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error("The isolated archive preflight did not return valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("The isolated archive preflight returned an invalid report.");
  }
  const report = parsed as Record<string, unknown>;
  const stringFields = ["packageName", "packageVersion", "sha256"];
  const numberFields = [
    "compressedBytes",
    "expandedBytes",
    "expandedFileBytes",
    "entryCount",
    "fileCount",
    "directoryCount",
    "maxPathDepth",
  ];
  if (
    stringFields.some((field) => typeof report[field] !== "string") ||
    numberFields.some((field) => !Number.isSafeInteger(report[field]))
  ) {
    throw new Error("The isolated archive preflight returned missing or invalid report fields.");
  }
  return report as unknown as NpmTarballPreflightReport;
}

function assertWithinTransactionLimits(
  input: VercelNpmBundleTransactionOptions,
): void {
  if (
    !Number.isSafeInteger(input.expectedPackageCount) ||
    input.expectedPackageCount <= 0 ||
    input.expectedToolchainArtifactCount !== 1 ||
    !/^\\d+\\.\\d+\\.\\d+$/.test(input.npmCliVersion) ||
    !input.npmCliNodeEngine ||
    validRange(input.npmCliNodeEngine) === null ||
    !/^[a-f0-9]{64}$/.test(input.npmCliSha256) ||
    input.expectedPackageCount > 100 ||
    !Number.isSafeInteger(input.maxCompressedBytes) ||
    input.maxCompressedBytes <= 0 ||
    input.maxCompressedBytes > MAX_NPM_DEPENDENCY_BUNDLE_COMPRESSED_BYTES ||
    !Number.isSafeInteger(input.maxExpandedBytes) ||
    input.maxExpandedBytes <= 0 ||
    input.maxExpandedBytes > MAX_NPM_DEPENDENCY_BUNDLE_EXPANDED_BYTES
  ) {
    throw new Error("The npm bundle transaction requested invalid package or byte limits.");
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("The npm dependency bundle transaction was cancelled.");
  error.name = "AbortError";
  throw error;
}

/**
 * Creates a single-use, deny-network Firecracker VM for verified npm artifacts.
 * The committed snapshot is the immutable bundle. No package code is extracted
 * or executed in this transaction.
 */
export async function beginVercelNpmBundleTransaction(
  input: VercelNpmBundleTransactionOptions,
  dependencies: VercelNpmBundleTransactionDependencies = {
    createSandbox: async () => Sandbox.create({
      image: "vercel/sandbox/node:24",
      persistent: false,
      networkPolicy: "deny-all",
      timeout: SANDBOX_SESSION_TIMEOUT_MS,
      resources: { vcpus: 1 },
    }),
    loadRuntimeFiles: loadNpmPreflightRuntimeFiles,
  },
): Promise<VercelNpmBundleTransactionHandle> {
  assertWithinTransactionLimits(input);
  throwIfAborted(input.signal);

  const sandbox = await dependencies.createSandbox();

  let finalized = false;
  let abortRequested = false;
  const staged = new Map<string, StagedArtifact>();
  let stagedToolchain: StagedToolchainArtifact | undefined;
  let totalCompressedBytes = 0;
  let totalExpandedBytes = 0;

  const onAbort = () => {
    abortRequested = true;
    void sandbox.stop().catch(() => undefined);
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });

  const cleanupListener = () => {
    input.signal?.removeEventListener("abort", onAbort);
  };

  try {
    throwIfAborted(input.signal);
    const runtimeFiles = await dependencies.loadRuntimeFiles();
    await sandbox.mkDir("project/node_modules/tar/dist/esm");
    await sandbox.mkDir("project/.engineering-director/preflight");
    await sandbox.mkDir(`project/${SANDBOX_ARTIFACT_DIRECTORY}`);
    await sandbox.writeFiles(runtimeFiles.map((file) => ({
      path: file.path.replace("/vercel/sandbox/", ""),
      content: file.content,
    })));

    const transaction: NpmDependencyBundleTransaction = {
      async stageToolchainArtifact(artifact) {
        throwIfAborted(input.signal);
        if (abortRequested || finalized || stagedToolchain) {
          throw new Error("The npm toolchain transaction is no longer active or already has a staged CLI.");
        }
        const expectedUrl = validateNpmTarballUrl(input.npmCliTarballUrl);
        const expectedPath = `/npm/-/npm-${input.npmCliVersion}.tgz`;
        const integrityCheck = verifyNpmArtifactIntegrity(artifact.integrity, artifact.bytes);
        const computedSha256 = createHash("sha256").update(artifact.bytes).digest("hex");
        if (
          artifact.name !== "npm" ||
          artifact.version !== input.npmCliVersion ||
          artifact.nodeEngine !== input.npmCliNodeEngine ||
          artifact.tarballUrl !== expectedUrl.href ||
          expectedUrl.pathname !== expectedPath ||
          artifact.integrity !== input.npmCliIntegrity ||
          artifact.sha256 !== input.npmCliSha256 ||
          computedSha256 !== artifact.sha256 ||
          artifact.bytes.byteLength === 0 ||
          artifact.bytes.byteLength > MAX_NPM_ARTIFACT_BYTES ||
          integrityCheck.status !== "verified" ||
          integrityCheck.weak ||
          integrityCheck.algorithm === null ||
          integrityCheck.algorithm === "sha1"
        ) {
          throw new Error("The npm CLI toolchain artifact does not match the verified immutable npm metadata.");
        }

        const sameDigestDependency = [...staged.values()].find((item) => item.sha256 === artifact.sha256);
        if (
          sameDigestDependency &&
          (sameDigestDependency.name !== artifact.name || sameDigestDependency.version !== artifact.version)
        ) {
          throw new Error("The npm CLI toolchain digest conflicts with an application dependency identity.");
        }
        if (
          sameToolchainDigest &&
          (sameToolchainDigest.name !== artifact.name || sameToolchainDigest.version !== artifact.version)
        ) {
          throw new Error("An application dependency digest conflicts with the npm CLI toolchain identity.");
        }
        const nextCompressedBytes = totalCompressedBytes + artifact.bytes.byteLength;
        if (nextCompressedBytes > input.maxCompressedBytes) {
          throw new Error("The Vercel sandbox transaction exceeded its compressed-byte budget.");
        }

        const relativeArtifactPath = `${SANDBOX_ARTIFACT_DIRECTORY}/${artifact.sha256}.tgz`;
        const absoluteArtifactPath = `${SANDBOX_PROJECT_ROOT}/${relativeArtifactPath}`;
        if (!sameDigestDependency) {
          await sandbox.writeFiles([{
            path: `project/${relativeArtifactPath}`,
            content: Buffer.from(artifact.bytes),
          }]);
        }

        const command = sameDigestDependency
          ? null
          : await sandbox.runCommand({
              cmd: "node",
              args: [
                `${SANDBOX_PROJECT_ROOT}/.engineering-director/preflight/npm-tarball-preflight-cli.mjs`,
                absoluteArtifactPath,
              ],
              cwd: SANDBOX_PROJECT_ROOT,
              timeoutMs: ARCHIVE_PREFLIGHT_TIMEOUT_MS,
            });
        const [stdout, stderr] = command
          ? await Promise.all([command.stdout(), command.stderr()])
          : ["", ""];
        if (command && command.exitCode !== 0) {
          throw new Error(stderr.length > 0
            ? "The isolated npm CLI archive preflight rejected the artifact."
            : "The isolated npm CLI archive preflight failed.");
        }

        const report = sameDigestDependency
          ? {
              packageName: sameDigestDependency.name,
              packageVersion: sameDigestDependency.version,
              sha256: sameDigestDependency.sha256,
              compressedBytes: sameDigestDependency.compressedBytes,
              expandedBytes: sameDigestDependency.expandedBytes,
              expandedFileBytes: sameDigestDependency.expandedFileBytes,
              entryCount: sameDigestDependency.entryCount,
              fileCount: sameDigestDependency.fileCount,
              directoryCount: sameDigestDependency.directoryCount,
              maxPathDepth: sameDigestDependency.maxPathDepth,
            }
          : parsePreflightReport(stdout);
        if (
          report.packageName !== "npm" ||
          report.packageVersion !== artifact.version ||
          report.sha256 !== artifact.sha256 ||
          report.compressedBytes !== artifact.bytes.byteLength
        ) {
          throw new Error("The isolated npm CLI preflight returned mismatched artifact identity.");
        }

        const nextExpandedBytes = totalExpandedBytes + report.expandedBytes;
        if (nextExpandedBytes > input.maxExpandedBytes) {
          throw new Error("The Vercel sandbox transaction exceeded its expanded-byte budget.");
        }

        stagedToolchain = {
          name: "npm",
          version: artifact.version,
          nodeEngine: artifact.nodeEngine,
          tarballUrl: artifact.tarballUrl,
          integrity: artifact.integrity,
          sha256: artifact.sha256,
          compressedBytes: artifact.bytes.byteLength,
          expandedBytes: report.expandedBytes,
          expandedFileBytes: report.expandedFileBytes,
          entryCount: report.entryCount,
          fileCount: report.fileCount,
          directoryCount: report.directoryCount,
          maxPathDepth: report.maxPathDepth,
        };
        totalCompressedBytes = nextCompressedBytes;
        totalExpandedBytes = nextExpandedBytes;
        return report;
      },

      async stageVerifiedArtifact(artifact) {
        throwIfAborted(input.signal);
        if (abortRequested || finalized) {
          throw new Error("The npm dependency bundle transaction is no longer active.");
        }
        if (
          !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
          artifact.bytes.byteLength === 0 ||
          artifact.bytes.byteLength > MAX_NPM_ARTIFACT_BYTES ||
          artifact.packageKey.length === 0 ||
          artifact.packageKey.length > 1_024 ||
          artifact.name.length === 0 ||
          artifact.name.length > 214 ||
          artifact.version.length === 0 ||
          artifact.version.length > 200
        ) {
          throw new Error("The npm dependency bundle contains invalid artifact metadata.");
        }

        const existing = staged.get(artifact.packageKey);
        if (existing) {
          throw new Error("The same lockfile package key was staged more than once.");
        }
        const sameDigest = [...staged.values()].find((item) => item.sha256 === artifact.sha256);
        const sameToolchainDigest = stagedToolchain?.sha256 === artifact.sha256
          ? stagedToolchain
          : undefined;
        if (
          sameDigest &&
          (sameDigest.name !== artifact.name || sameDigest.version !== artifact.version)
        ) {
          throw new Error("A content-addressed artifact was reused with conflicting package metadata.");
        }

        const nextCompressedBytes = totalCompressedBytes + artifact.bytes.byteLength;
        if (nextCompressedBytes > input.maxCompressedBytes) {
          throw new Error("The Vercel sandbox transaction exceeded its compressed-byte budget.");
        }

        const relativeArtifactPath = `${SANDBOX_ARTIFACT_DIRECTORY}/${artifact.sha256}.tgz`;
        const absoluteArtifactPath = `${SANDBOX_PROJECT_ROOT}/${relativeArtifactPath}`;
        if (!sameDigest && !sameToolchainDigest) {
          await sandbox.writeFiles([{
            path: `project/${relativeArtifactPath}`,
            content: Buffer.from(artifact.bytes),
          }]);
        }

        const command = sameDigest || sameToolchainDigest
          ? null
          : await sandbox.runCommand({
          cmd: "node",
          args: [
            `${SANDBOX_PROJECT_ROOT}/.engineering-director/preflight/npm-tarball-preflight-cli.mjs`,
            absoluteArtifactPath,
          ],
            cwd: SANDBOX_PROJECT_ROOT,
            timeoutMs: ARCHIVE_PREFLIGHT_TIMEOUT_MS,
          });
        const [stdout, stderr] = command
          ? await Promise.all([command.stdout(), command.stderr()])
          : ["", ""];
        if (command && command.exitCode !== 0) {
          throw new Error(
            stderr.length > 0
              ? "The isolated npm archive preflight rejected the artifact."
              : "The isolated npm archive preflight failed.",
          );
        }

        const report = sameDigest
          ? {
              packageName: sameDigest.name,
              packageVersion: sameDigest.version,
              sha256: sameDigest.sha256,
              compressedBytes: sameDigest.compressedBytes,
              expandedBytes: sameDigest.expandedBytes,
              expandedFileBytes: sameDigest.expandedFileBytes,
              entryCount: sameDigest.entryCount,
              fileCount: sameDigest.fileCount,
              directoryCount: sameDigest.directoryCount,
              maxPathDepth: sameDigest.maxPathDepth,
            }
          : sameToolchainDigest
            ? {
                packageName: sameToolchainDigest.name,
                packageVersion: sameToolchainDigest.version,
                sha256: sameToolchainDigest.sha256,
                compressedBytes: sameToolchainDigest.compressedBytes,
                expandedBytes: sameToolchainDigest.expandedBytes,
                expandedFileBytes: sameToolchainDigest.expandedFileBytes,
                entryCount: sameToolchainDigest.entryCount,
                fileCount: sameToolchainDigest.fileCount,
                directoryCount: sameToolchainDigest.directoryCount,
                maxPathDepth: sameToolchainDigest.maxPathDepth,
              }
            : parsePreflightReport(stdout);
        if (
          report.sha256 !== artifact.sha256 ||
          report.compressedBytes !== artifact.bytes.byteLength ||
          report.packageName !== artifact.name ||
          report.packageVersion !== artifact.version
        ) {
          throw new Error("The isolated archive preflight returned mismatched artifact identity.");
        }

        const nextExpandedBytes = totalExpandedBytes + report.expandedBytes;
        if (nextExpandedBytes > input.maxExpandedBytes) {
          throw new Error("The Vercel sandbox transaction exceeded its expanded-byte budget.");
        }

        staged.set(artifact.packageKey, {
          packageKey: artifact.packageKey,
          name: artifact.name,
          version: artifact.version,
          sha256: artifact.sha256,
          compressedBytes: artifact.bytes.byteLength,
          expandedBytes: report.expandedBytes,
          expandedFileBytes: report.expandedFileBytes,
          entryCount: report.entryCount,
          fileCount: report.fileCount,
          directoryCount: report.directoryCount,
          maxPathDepth: report.maxPathDepth,
          hasInstallScript: artifact.hasInstallScript,
        });
        totalCompressedBytes = nextCompressedBytes;
        totalExpandedBytes = nextExpandedBytes;
        return report;
      },

      async commit() {
        throwIfAborted(input.signal);
        if (abortRequested || finalized) {
          throw new Error("The npm dependency bundle transaction cannot be committed.");
        }
        if (
          staged.size !== input.expectedPackageCount ||
          (stagedToolchain ? 1 : 0) !== input.expectedToolchainArtifactCount
        ) {
          throw new Error("The staged application or toolchain artifact count does not match the immutable plan.");
        }

        const manifest = {
          schemaVersion: 2,
          repository: input.repository,
          commitSha: input.commitSha,
          planId: input.planId,
          packageJsonSha256: input.packageJsonSha256,
          packageLockSha256: input.packageLockSha256,
          packageManager: input.packageManager,
          nodeEngine: input.nodeEngine,
          artifactCount: staged.size,
          toolchainArtifactCount: 1,
          compressedBytes: totalCompressedBytes,
          expandedBytes: totalExpandedBytes,
          artifacts: [...staged.values()].sort((left, right) =>
            left.packageKey.localeCompare(right.packageKey)
          ),
          toolchain: { npmCli: stagedToolchain },
        };
        await sandbox.writeFiles([{
          path: `project/${SANDBOX_BUNDLE_MANIFEST}`,
          content: Buffer.from(JSON.stringify(manifest)),
        }]);

        const snapshot = await sandbox.snapshot();
        finalized = true;
        cleanupListener();
        return {
          bundleId: snapshot.snapshotId,
          artifactCount: staged.size,
          toolchainArtifactCount: 1,
          compressedBytes: totalCompressedBytes,
          expandedBytes: totalExpandedBytes,
        };
      },

      async rollback() {
        if (finalized) return;
        finalized = true;
        cleanupListener();
        await sandbox.stop();
      },
    };

    return {
      transaction,
    };
  } catch (error) {
    cleanupListener();
    await sandbox.stop().catch(() => undefined);
    throw error;
  }
}


/**
 * Wires the trusted GitHub reader, fixed-registry downloader, and isolated
 * Vercel snapshot transaction into the internal coordinator. This factory
 * does not expose an agent tool or grant approval.
 */
export function createVercelNpmDependencyBundleDependencies(): NpmDependencyBundleDependencies {
  return {
    ...defaultNpmDependencyBundleDependencies,
    beginTransaction: async (input) => {
      if (process.env.VERCEL !== "1") {
        throw new Error("Vercel npm dependency bundle acquisition is available only in the hosted Vercel runtime.");
      }
      const handle = await beginVercelNpmBundleTransaction(input);
      return handle.transaction;
    },
  };
}
