import { getExecutionProvider } from "./execution-provider.js";
import { loadNpmPreflightRuntimeFiles } from "./npm-preflight-runtime.js";
import {
  MAX_NPM_ARTIFACT_BYTES,
} from "./npm-integrity.js";
import {
  MAX_NPM_DEPENDENCY_BUNDLE_COMPRESSED_BYTES,
  MAX_NPM_DEPENDENCY_BUNDLE_EXPANDED_BYTES,
  defaultNpmDependencyBundleDependencies,
  type NpmDependencyBundleDependencies,
  type NpmDependencyBundleTransaction,
} from "./npm-dependency-bundle.js";
import type { AcquiredNpmCliArtifact } from "./npm-cli-acquisition.js";
import type { NpmCliExtractionReport } from "./npm-cli-extract-runner.mjs";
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
  maxCompressedBytes: number;
  maxExpandedBytes: number;
  signal?: AbortSignal;
}

export interface VercelNpmBundleTransactionHandle {
  transaction: NpmDependencyBundleTransaction;
}

export interface VercelNpmSandboxCommandResult {
  exitCode: number;
  stdout(options?: { signal?: AbortSignal }): Promise<string>;
  stderr(options?: { signal?: AbortSignal }): Promise<string>;
}

export interface VercelNpmSandbox {
  mkDir(path: string, options?: { signal?: AbortSignal }): Promise<void>;
  writeFiles(files: Array<{ path: string; content: Buffer }>, options?: { signal?: AbortSignal }): Promise<void>;
  runCommand(options: {
    cmd: string;
    args: string[];
    cwd: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<VercelNpmSandboxCommandResult>;
  snapshot(options?: { signal?: AbortSignal }): Promise<{ snapshotId: string }>;
  stop(): Promise<unknown>;
}

export interface VercelNpmBundleTransactionDependencies {
  createSandbox(signal?: AbortSignal): Promise<VercelNpmSandbox>;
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
    createSandbox: async (signal) => getExecutionProvider().create({
      image: "vercel/sandbox/node:24",
      persistent: false,
      networkPolicy: "deny-all",
      timeout: SANDBOX_SESSION_TIMEOUT_MS,
      resources: { vcpus: 1 },
      signal,
    }),
    loadRuntimeFiles: loadNpmPreflightRuntimeFiles,
  },
): Promise<VercelNpmBundleTransactionHandle> {
  assertWithinTransactionLimits(input);
  throwIfAborted(input.signal);

  let sandbox: VercelNpmSandbox | undefined;
  let finalized = false;
  let abortRequested = false;
  let stopPromise: Promise<unknown> | undefined;
  const stopSandbox = () => {
    if (!sandbox) return Promise.resolve();
    stopPromise ??= sandbox.stop();
    return stopPromise;
  };
  const staged = new Map<string, StagedArtifact>();
  let npmCli: NpmCliExtractionReport | undefined;
  let totalCompressedBytes = 0;
  let totalExpandedBytes = 0;

  const onAbort = () => {
    abortRequested = true;
    void stopSandbox().catch(() => undefined);
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });

  const cleanupListener = () => {
    input.signal?.removeEventListener("abort", onAbort);
  };

  try {
    throwIfAborted(input.signal);
    const createdSandbox = await dependencies.createSandbox(input.signal);
    sandbox = createdSandbox;
    if (abortRequested || input.signal?.aborted) {
      await stopSandbox().catch(() => undefined);
      throwIfAborted(input.signal);
      throw new Error("The npm dependency bundle transaction was cancelled.");
    }
    const activeSandbox = createdSandbox;
    const runtimeFiles = await dependencies.loadRuntimeFiles();
    throwIfAborted(input.signal);
    await activeSandbox.mkDir("project/node_modules/tar/dist/esm", { signal: input.signal });
    throwIfAborted(input.signal);
    await activeSandbox.mkDir("project/.engineering-director/preflight", { signal: input.signal });
    throwIfAborted(input.signal);
    await activeSandbox.mkDir(`project/${SANDBOX_ARTIFACT_DIRECTORY}`, { signal: input.signal });
    throwIfAborted(input.signal);
    await activeSandbox.writeFiles(runtimeFiles.map((file) => ({
      path: file.path.replace("/vercel/sandbox/", ""),
      content: file.content,
    })), { signal: input.signal });
    throwIfAborted(input.signal);

    const transaction: NpmDependencyBundleTransaction = {
      async stageVerifiedNpmCliArtifact(artifact: AcquiredNpmCliArtifact & { signal?: AbortSignal }) {
        throwIfAborted(input.signal);
        if (abortRequested || finalized || npmCli) {
          throw new Error("The npm CLI toolchain can only be staged once in an active bundle transaction.");
        }
        if (
          artifact.name !== "npm" ||
          !/^\d+\.\d+\.\d+$/.test(artifact.version) ||
          artifact.byteLength !== artifact.bytes.byteLength ||
          artifact.byteLength <= 0 ||
          artifact.byteLength > 50 * 1024 * 1024 ||
          !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
          typeof artifact.nodeEngine !== "string" ||
          artifact.nodeEngine.length === 0 ||
          artifact.nodeEngine.length > 256
        ) {
          throw new Error("The acquired npm CLI toolchain metadata is invalid.");
        }
        const nextCompressedBytes = totalCompressedBytes + artifact.byteLength;
        if (nextCompressedBytes > input.maxCompressedBytes) {
          throw new Error("The Vercel sandbox transaction exceeded its compressed-byte budget.");
        }
        const relativeArtifactPath = `${SANDBOX_ARTIFACT_DIRECTORY}/${artifact.sha256}.tgz`;
        const absoluteArtifactPath = `${SANDBOX_PROJECT_ROOT}/${relativeArtifactPath}`;
        await activeSandbox.writeFiles([{
          path: `project/${relativeArtifactPath}`,
          content: Buffer.from(artifact.bytes),
        }], { signal: input.signal });
        throwIfAborted(input.signal);
        const command = await activeSandbox.runCommand({
          cmd: "node",
          args: [
            `${SANDBOX_PROJECT_ROOT}/.engineering-director/preflight/npm-cli-extract-cli.mjs`,
            artifact.sha256,
            artifact.version,
            artifact.nodeEngine,
          ],
          cwd: SANDBOX_PROJECT_ROOT,
          timeoutMs: ARCHIVE_PREFLIGHT_TIMEOUT_MS,
          signal: input.signal,
        });
        throwIfAborted(input.signal);
        const [stdout, stderr] = await Promise.all([
          command.stdout({ signal: input.signal }),
          command.stderr({ signal: input.signal }),
        ]);
        throwIfAborted(input.signal);
        if (command.exitCode !== 0) {
          throw new Error(stderr.length > 0
            ? "The isolated npm CLI archive extraction preflight rejected the toolchain."
            : "The isolated npm CLI archive extraction preflight failed.");
        }
        if (Buffer.byteLength(stdout, "utf8") > MAX_PREFLIGHT_OUTPUT_BYTES) {
          throw new Error("The isolated npm CLI extraction report exceeded its output limit.");
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(stdout);
        } catch {
          throw new Error("The isolated npm CLI extraction preflight did not return valid JSON.");
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("The isolated npm CLI extraction preflight returned an invalid report.");
        }
        const report = parsed as Record<string, unknown>;
        if (
          report.name !== "npm" ||
          report.version !== artifact.version ||
          report.nodeEngine !== artifact.nodeEngine ||
          report.archiveSha256 !== artifact.sha256 ||
          report.compressedBytes !== artifact.byteLength ||
          report.cliPath !== "/tmp/engineering-director-npm-cli/bin/npm-cli.js" ||
          !Number.isSafeInteger(report.expandedBytes) ||
          (report.expandedBytes as number) <= 0 ||
          (report.expandedBytes as number) > 100 * 1024 * 1024
        ) {
          throw new Error("The isolated npm CLI extraction preflight returned mismatched toolchain metadata.");
        }
        const extractionReport = report as unknown as NpmCliExtractionReport;
        const nextExpandedBytes = totalExpandedBytes + extractionReport.expandedBytes;
        if (nextExpandedBytes > input.maxExpandedBytes) {
          throw new Error("The Vercel sandbox transaction exceeded its expanded-byte budget.");
        }
        npmCli = extractionReport;
        totalCompressedBytes = nextCompressedBytes;
        totalExpandedBytes = nextExpandedBytes;
        return extractionReport;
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

        if (npmCli?.archiveSha256 === artifact.sha256) {
          throw new Error("The npm CLI toolchain archive cannot also be used as a project dependency artifact.");
        }
        const existing = staged.get(artifact.packageKey);
        if (existing) {
          throw new Error("The same lockfile package key was staged more than once.");
        }
        const sameDigest = [...staged.values()].find((item) => item.sha256 === artifact.sha256);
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
        if (!sameDigest) {
          await activeSandbox.writeFiles([{
            path: `project/${relativeArtifactPath}`,
            content: Buffer.from(artifact.bytes),
          }], { signal: input.signal });
          throwIfAborted(input.signal);
        }

        const command = sameDigest
          ? null
          : await activeSandbox.runCommand({
          cmd: "node",
          args: [
            `${SANDBOX_PROJECT_ROOT}/.engineering-director/preflight/npm-tarball-preflight-cli.mjs`,
            absoluteArtifactPath,
          ],
            cwd: SANDBOX_PROJECT_ROOT,
            timeoutMs: ARCHIVE_PREFLIGHT_TIMEOUT_MS,
            signal: input.signal,
          });
        throwIfAborted(input.signal);
        const [stdout, stderr] = command
          ? await Promise.all([
              command.stdout({ signal: input.signal }),
              command.stderr({ signal: input.signal }),
            ])
          : ["", ""];
        throwIfAborted(input.signal);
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
        if (staged.size !== input.expectedPackageCount || !npmCli) {
          throw new Error("The staged dependency artifacts and exact npm CLI toolchain do not match the immutable dependency plan.");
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
          npmCli: {
            version: npmCli.version,
            nodeEngine: npmCli.nodeEngine,
            sha256: npmCli.archiveSha256,
            compressedBytes: npmCli.compressedBytes,
            expandedBytes: npmCli.expandedBytes,
          },
          artifactCount: staged.size,
          compressedBytes: totalCompressedBytes,
          expandedBytes: totalExpandedBytes,
          artifacts: [...staged.values()].sort((left, right) =>
            left.packageKey.localeCompare(right.packageKey)
          ),
        };
        await activeSandbox.writeFiles([{
          path: `project/${SANDBOX_BUNDLE_MANIFEST}`,
          content: Buffer.from(JSON.stringify(manifest)),
        }], { signal: input.signal });
        throwIfAborted(input.signal);

        // Cancellation can arrive while the manifest is written or while
        // Vercel creates the snapshot. Check on both sides of that async work
        // so a cancelled acquisition is never reported as a committed bundle.
        throwIfAborted(input.signal);
        const snapshot = await activeSandbox.snapshot({ signal: input.signal });
        throwIfAborted(input.signal);
        if (abortRequested) {
          throw new Error("The npm dependency bundle transaction was cancelled.");
        }
        finalized = true;
        cleanupListener();
        // The immutable snapshot is now the bundle. Stop the temporary builder
        // VM immediately instead of leaving it alive until its session timeout.
        await stopSandbox().catch(() => undefined);
        return {
          bundleId: snapshot.snapshotId,
          artifactCount: staged.size,
          compressedBytes: totalCompressedBytes,
          expandedBytes: totalExpandedBytes,
          npmCli: {
            version: npmCli.version,
            nodeEngine: npmCli.nodeEngine,
            sha256: npmCli.archiveSha256,
            compressedBytes: npmCli.compressedBytes,
            expandedBytes: npmCli.expandedBytes,
          },
        };
      },

      async rollback() {
        if (finalized) return;
        finalized = true;
        cleanupListener();
        await stopSandbox();
      },
    };

    return {
      transaction,
    };
  } catch (error) {
    cleanupListener();
    await stopSandbox().catch(() => undefined);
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
