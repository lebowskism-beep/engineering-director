import { Writable } from "node:stream";
import { Sandbox } from "@vercel/sandbox";
import { satisfies, valid, validRange } from "semver";
import { parseRepositoryTarget } from "../security/repository-target.js";
import { createNpmInstallPlanFromSources } from "./npm-install-plan-service.js";
import { createOfflineNpmLockfile } from "./npm-offline-lockfile.js";
import {
  containsHighConfidenceSecret,
  isNodeTestFile,
  isSensitiveWorkspacePath,
  MAX_ISOLATED_TEST_BYTES,
  MAX_ISOLATED_TEST_FILES,
  MAX_ISOLATED_TEST_OUTPUT_BYTES,
} from "./isolated-node-tests.js";
import {
  MAX_NPM_DEPENDENCY_BUNDLE_COMPRESSED_BYTES,
  MAX_NPM_DEPENDENCY_BUNDLE_EXPANDED_BYTES,
} from "./npm-dependency-bundle.js";
import { validateNpmTarballUrl } from "./npm-acquisition.js";
import { verifyNpmArtifactIntegrity } from "./npm-integrity.js";
import {
  validateWorkspaceText,
  workspaceFilePath,
} from "./workspace-path.js";

const PROJECT_ROOT = "/vercel/sandbox/project";
const BUNDLE_MANIFEST_PATH = `${PROJECT_ROOT}/.engineering-director/bundle-manifest.json`;
const INSTALL_SESSION_TIMEOUT_MS = 10 * 60 * 1000;
const VERSION_COMMAND_TIMEOUT_MS = 5_000;
const NPM_CLI_EXTRACTION_TIMEOUT_MS = 60_000;
const ARTIFACT_VERIFY_TIMEOUT_MS = 5_000;
const NPM_CLI_ENTRYPOINT = "/tmp/engineering-director-npm-cli/bin/npm-cli.js";
const NPM_INSTALL_COMMAND_TIMEOUT_MS = 3 * 60 * 1000;
const NODE_TEST_COMMAND_TIMEOUT_MS = 30_000;
const MAX_NPM_BUNDLE_PACKAGES = 100;
const MAX_BUNDLE_MANIFEST_BYTES = 256 * 1024;

export interface OfflineInstallWorkspaceFile {
  path: string;
  content: string;
}

export interface OfflineInstallSandboxCommandResult {
  exitCode: number;
}

export interface OfflineInstallSandbox {
  readFileToBuffer(input: { path: string }): Promise<Buffer | null>;
  writeFiles(files: Array<{ path: string; content: Buffer }>): Promise<void>;
  runCommand(options: {
    cmd: string;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
    timeoutMs: number;
    stdout?: Writable;
    stderr?: Writable;
  }): Promise<OfflineInstallSandboxCommandResult>;
  stop(): Promise<unknown>;
}

export interface OfflineInstallDependencies {
  createSandbox(snapshotId: string): Promise<OfflineInstallSandbox>;
}

export interface OfflineInstallInput {
  repository: string;
  commitSha: string;
  planId: string;
  bundleId: string;
  files: OfflineInstallWorkspaceFile[];
  signal?: AbortSignal;
}

export interface OfflineInstallReport {
  status: "passed" | "failed" | "blocked";
  repository: string;
  commitSha: string;
  planId: string;
  bundleId: string;
  packageCount: number;
  installScriptPackageCount: number;
  rootLifecycleScriptsSkipped: string[];
  warnings: string[];
  filesTransferred: number;
  bytesTransferred: number;
  nodeVersion: string | null;
  npmVersion: string | null;
  installExitCode: number | null;
  testExitCode: number | null;
  installStdout: string;
  installStderr: string;
  testStdout: string;
  testStderr: string;
  installOutputTruncated: boolean;
  testOutputTruncated: boolean;
  durationMs: number;
  reason?: string;
}

interface BoundedOutput {
  stream: Writable;
  text(): string;
  truncated(): boolean;
}

interface BundleArtifact {
  packageKey: string;
  name: string;
  version: string;
  sha256: string;
  compressedBytes: number;
  expandedBytes: number;
  hasInstallScript: boolean;
}

interface BundleToolchainNpmCli {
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

interface BundleManifest {
  schemaVersion: 2;
  repository: string;
  commitSha: string;
  planId: string;
  packageJsonSha256: string;
  packageLockSha256: string;
  packageManager: string;
  nodeEngine: string | null;
  artifactCount: number;
  toolchainArtifactCount: 1;
  compressedBytes: number;
  expandedBytes: number;
  artifacts: BundleArtifact[];
  toolchain: { npmCli: BundleToolchainNpmCli };
}

interface CommandOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

function boundedOutput(limit: number): BoundedOutput {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let wasTruncated = false;
  const stream = new Writable({
    write(chunk: Buffer | string, encoding, callback) {
      const buffer = Buffer.isBuffer(chunk)
        ? Buffer.from(chunk)
        : Buffer.from(chunk, encoding);
      const remaining = Math.max(0, limit - bytes);
      if (remaining > 0) {
        const accepted = buffer.subarray(0, remaining);
        chunks.push(accepted);
        bytes += accepted.byteLength;
      }
      if (buffer.byteLength > remaining) wasTruncated = true;
      callback();
    },
  });
  return {
    stream,
    text: () => Buffer.concat(chunks).toString("utf8"),
    truncated: () => wasTruncated,
  };
}

function blocked(
  input: OfflineInstallInput,
  repository: string,
  reason: string,
  durationMs: number,
): OfflineInstallReport {
  return {
    status: "blocked",
    repository,
    commitSha: input.commitSha,
    planId: input.planId,
    bundleId: input.bundleId,
    packageCount: 0,
    installScriptPackageCount: 0,
    rootLifecycleScriptsSkipped: [],
    warnings: [],
    filesTransferred: 0,
    bytesTransferred: 0,
    nodeVersion: null,
    npmVersion: null,
    installExitCode: null,
    testExitCode: null,
    installStdout: "",
    installStderr: "",
    testStdout: "",
    testStderr: "",
    installOutputTruncated: false,
    testOutputTruncated: false,
    durationMs,
    reason,
  };
}

function failed(
  input: OfflineInstallInput,
  repository: string,
  reason: string,
  durationMs: number,
  values: Partial<OfflineInstallReport> = {},
): OfflineInstallReport {
  return {
    ...blocked(input, repository, reason, durationMs),
    status: "failed",
    ...values,
  };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("The isolated npm install was cancelled.");
  error.name = "AbortError";
  throw error;
}

function validateWorkspaceFiles(
  repository: string,
  files: OfflineInstallWorkspaceFile[],
): { bytes: number; reason?: string } {
  if (files.length === 0) return { bytes: 0, reason: "No staged workspace files are available." };
  if (files.length > MAX_ISOLATED_TEST_FILES) {
    return { bytes: 0, reason: "The workspace exceeds the 400-file isolated transfer limit." };
  }

  const seen = new Set<string>();
  let totalBytes = 0;
  for (const file of files) {
    try {
      workspaceFilePath(repository, file.path);
      const size = validateWorkspaceText(file.content);
      if (size > 100 * 1024) {
        return { bytes: totalBytes, reason: "A workspace file exceeds the 100 KB transfer limit." };
      }
      if (seen.has(file.path)) {
        return { bytes: totalBytes, reason: "The workspace contains duplicate file paths." };
      }
      seen.add(file.path);
      if (file.path.split("/").some((segment) => segment.toLowerCase() === "node_modules")) {
        return { bytes: totalBytes, reason: "Pre-existing node_modules content is not accepted; dependencies must come only from the approved artifact bundle." };
      }
      if (isSensitiveWorkspacePath(file.path)) {
        return { bytes: totalBytes, reason: "The workspace contains a credential-bearing path; isolated installation is blocked." };
      }
      if (containsHighConfidenceSecret(file.content)) {
        return { bytes: totalBytes, reason: "A workspace file contains a high-confidence credential pattern; isolated installation is blocked." };
      }
      totalBytes += size;
      if (totalBytes > MAX_ISOLATED_TEST_BYTES) {
        return { bytes: totalBytes, reason: "The workspace exceeds the 20 MB isolated transfer limit." };
      }
    } catch {
      return { bytes: totalBytes, reason: "The workspace contains an invalid path or non-text file." };
    }
  }

  if (!files.some((file) => isNodeTestFile(file.path))) {
    return {
      bytes: totalBytes,
      reason: "No supported JavaScript Node.js test files were found. The first dependency-enabled runner requires tests before it can report success.",
    };
  }
  return { bytes: totalBytes };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBundleManifest(bytes: Buffer): BundleManifest {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_BUNDLE_MANIFEST_BYTES) {
    throw new Error("The dependency bundle manifest is empty or exceeds its size limit.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("The dependency bundle manifest is not valid JSON.");
  }
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== 2 ||
    !Array.isArray(parsed.artifacts) ||
    !isRecord(parsed.toolchain) ||
    !isRecord(parsed.toolchain.npmCli)
  ) {
    throw new Error("The dependency bundle manifest has an unsupported schema.");
  }

  const stringFields = [
    "repository",
    "commitSha",
    "planId",
    "packageJsonSha256",
    "packageLockSha256",
    "packageManager",
  ];
  if (stringFields.some((field) => typeof parsed[field] !== "string")) {
    throw new Error("The dependency bundle manifest is missing source provenance.");
  }
  if (parsed.nodeEngine !== null && typeof parsed.nodeEngine !== "string") {
    throw new Error("The dependency bundle manifest has an invalid Node engine range.");
  }
  const numberFields = ["artifactCount", "compressedBytes", "expandedBytes"];
  if (numberFields.some((field) => !Number.isSafeInteger(parsed[field]))) {
    throw new Error("The dependency bundle manifest has invalid size or count metadata.");
  }

  const artifacts: BundleArtifact[] = [];
  for (const raw of parsed.artifacts) {
    if (!isRecord(raw)) throw new Error("The dependency bundle contains an invalid artifact record.");
    if (
      typeof raw.packageKey !== "string" ||
      typeof raw.name !== "string" ||
      typeof raw.version !== "string" ||
      typeof raw.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(raw.sha256) ||
      typeof raw.hasInstallScript !== "boolean" ||
      !Number.isSafeInteger(raw.compressedBytes) ||
      !Number.isSafeInteger(raw.expandedBytes)
    ) {
      throw new Error("The dependency bundle contains malformed artifact metadata.");
    }
    artifacts.push(raw as unknown as BundleArtifact);
  }

  const rawNpmCli = parsed.toolchain.npmCli;
  const npmCliStringFields = ["name", "version", "nodeEngine", "tarballUrl", "integrity", "sha256"];
  const npmCliNumberFields = [
    "compressedBytes",
    "expandedBytes",
    "expandedFileBytes",
    "entryCount",
    "fileCount",
    "directoryCount",
    "maxPathDepth",
  ];
  if (
    npmCliStringFields.some((field) => typeof rawNpmCli[field] !== "string") ||
    npmCliNumberFields.some((field) => !Number.isSafeInteger(rawNpmCli[field]))
  ) {
    throw new Error("The npm CLI toolchain record is missing required metadata.");
  }
  const npmCli = rawNpmCli as unknown as BundleToolchainNpmCli;
  let npmCliUrl: URL;
  try {
    npmCliUrl = validateNpmTarballUrl(npmCli.tarballUrl);
  } catch {
    throw new Error("The npm CLI toolchain tarball URL is invalid.");
  }
  const npmCliIntegrity = verifyNpmArtifactIntegrity(npmCli.integrity, new Uint8Array([0]));
  if (
    npmCli.name !== "npm" ||
    !/^\d+\.\d+\.\d+$/.test(npmCli.version) ||
    npmCli.nodeEngine.length === 0 ||
    npmCli.nodeEngine.length > 256 ||
    validRange(npmCli.nodeEngine) === null ||
    npmCliUrl.pathname !== `/npm/-/npm-${npmCli.version}.tgz` ||
    !/^[a-f0-9]{64}$/.test(npmCli.sha256) ||
    npmCliIntegrity.status === "missing" ||
    npmCliIntegrity.status === "malformed" ||
    npmCliIntegrity.algorithm === null ||
    npmCliIntegrity.algorithm === "sha1" ||
    npmCliIntegrity.weak ||
    npmCli.compressedBytes <= 0 ||
    npmCli.compressedBytes > 50 * 1024 * 1024 ||
    npmCli.expandedBytes <= 0 ||
    npmCli.expandedBytes > 100 * 1024 * 1024 ||
    npmCli.expandedFileBytes <= 0 ||
    npmCli.expandedFileBytes > 100 * 1024 * 1024 ||
    npmCli.entryCount <= 0 ||
    npmCli.entryCount > 10_000 ||
    npmCli.fileCount <= 0 ||
    npmCli.fileCount > 10_000 ||
    npmCli.directoryCount < 0 ||
    npmCli.directoryCount > 10_000 ||
    npmCli.maxPathDepth <= 0 ||
    npmCli.maxPathDepth > 64
  ) {
    throw new Error("The npm CLI toolchain record is invalid or exceeds archive limits.");
  }

  const compressedBytes = parsed.compressedBytes as number;
  const expandedBytes = parsed.expandedBytes as number;
  if (
    parsed.artifactCount !== artifacts.length ||
    parsed.toolchainArtifactCount !== 1 ||
    artifacts.length === 0 ||
    artifacts.length > MAX_NPM_BUNDLE_PACKAGES ||
    artifacts.some((artifact) =>
      artifact.compressedBytes <= 0 ||
      artifact.compressedBytes > 50 * 1024 * 1024 ||
      artifact.expandedBytes <= 0 ||
      artifact.expandedBytes > 100 * 1024 * 1024
    ) ||
    compressedBytes <= 0 ||
    compressedBytes > MAX_NPM_DEPENDENCY_BUNDLE_COMPRESSED_BYTES ||
    expandedBytes <= 0 ||
    expandedBytes > MAX_NPM_DEPENDENCY_BUNDLE_EXPANDED_BYTES ||
    artifacts.reduce((total, artifact) => total + artifact.compressedBytes, 0) + npmCli.compressedBytes !== compressedBytes ||
    artifacts.reduce((total, artifact) => total + artifact.expandedBytes, 0) + npmCli.expandedBytes !== expandedBytes
  ) {
    throw new Error("The dependency bundle manifest exceeds limits or has inconsistent totals.");
  }

  return parsed as unknown as BundleManifest;
}

function validateBundleAgainstPlan(
  bundle: BundleManifest,
  input: OfflineInstallInput,
  repository: string,
  commitSha: string,
  plan: ReturnType<typeof createNpmInstallPlanFromSources>,
): void {
  if (
    bundle.repository !== repository ||
    bundle.commitSha !== commitSha ||
    bundle.planId !== input.planId.toLowerCase() ||
    bundle.packageJsonSha256 !== plan.packageJsonSha256 ||
    bundle.packageLockSha256 !== plan.packageLockSha256 ||
    bundle.packageManager !== plan.packageManager ||
    bundle.nodeEngine !== plan.nodeEngine ||
    bundle.artifactCount !== plan.packageCount ||
    bundle.artifacts.length !== plan.packages.length ||
    bundle.toolchainArtifactCount !== 1 ||
    bundle.toolchain.npmCli.version !== plan.packageManager?.split("@")[1]?.split("+")[0]
  ) {
    throw new Error("The stored dependency bundle does not match the approved immutable source plan.");
  }

  const artifacts = new Map(bundle.artifacts.map((artifact) => [artifact.packageKey, artifact]));
  if (artifacts.size !== bundle.artifacts.length) {
    throw new Error("The dependency bundle contains duplicate package keys.");
  }
  for (const planned of plan.packages) {
    const acquired = artifacts.get(planned.packageKey);
    if (
      !acquired ||
      acquired.name !== planned.name ||
      acquired.version !== planned.version ||
      acquired.hasInstallScript !== planned.hasInstallScript
    ) {
      throw new Error("The dependency bundle package graph differs from the approved lockfile.");
    }
  }
}

function parseNpmCliExtractionReport(
  output: string,
  expected: BundleToolchainNpmCli,
): string {
  if (Buffer.byteLength(output, "utf8") > MAX_ISOLATED_TEST_OUTPUT_BYTES) {
    throw new Error("The npm CLI extraction report exceeded its output limit.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error("The npm CLI extractor did not return valid JSON.");
  }
  if (!isRecord(parsed)) {
    throw new Error("The npm CLI extractor returned an invalid report.");
  }
  const numericFields = [
    "compressedBytes",
    "expandedBytes",
    "expandedFileBytes",
    "entryCount",
    "fileCount",
    "directoryCount",
    "maxPathDepth",
  ];
  if (
    numericFields.some((field) => !Number.isSafeInteger(parsed[field])) ||
    parsed.name !== "npm" ||
    parsed.version !== expected.version ||
    parsed.nodeEngine !== expected.nodeEngine ||
    parsed.archiveSha256 !== expected.sha256 ||
    parsed.cliPath !== NPM_CLI_ENTRYPOINT ||
    parsed.compressedBytes !== expected.compressedBytes ||
    parsed.expandedBytes !== expected.expandedBytes ||
    parsed.expandedFileBytes !== expected.expandedFileBytes ||
    parsed.entryCount !== expected.entryCount ||
    parsed.fileCount !== expected.fileCount ||
    parsed.directoryCount !== expected.directoryCount ||
    parsed.maxPathDepth !== expected.maxPathDepth
  ) {
    throw new Error("The npm CLI extraction report does not match the verified bundle toolchain record.");
  }
  return NPM_CLI_ENTRYPOINT;
}

async function runBoundedCommand(
  sandbox: OfflineInstallSandbox,
  command: { cmd: string; args: string[]; cwd: string; env?: Record<string, string>; timeoutMs: number },
): Promise<CommandOutput> {
  const stdout = boundedOutput(MAX_ISOLATED_TEST_OUTPUT_BYTES);
  const stderr = boundedOutput(MAX_ISOLATED_TEST_OUTPUT_BYTES);
  const result = await sandbox.runCommand({
    ...command,
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  return {
    exitCode: result.exitCode,
    stdout: stdout.text(),
    stderr: stderr.text(),
    stdoutTruncated: stdout.truncated(),
    stderrTruncated: stderr.truncated(),
  };
}

const NPM_INSTALL_ENV = {
  HOME: "/tmp/engineering-director-home",
  NPM_CONFIG_USERCONFIG: "/dev/null",
  npm_config_cache: "/tmp/engineering-director-npm-cache",
  npm_config_offline: "true",
  npm_config_ignore_scripts: "true",
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
  npm_config_fetch_retries: "0",
};

export async function installNpmDependenciesInIsolatedSandbox(
  input: OfflineInstallInput,
  dependencies: OfflineInstallDependencies = {
    createSandbox: async (snapshotId) => {
      if (process.env.VERCEL !== "1") {
        throw new Error("Isolated npm installation is available only in the hosted Vercel runtime.");
      }
      return Sandbox.create({
        source: { type: "snapshot", snapshotId },
        persistent: false,
        networkPolicy: "deny-all",
        timeout: INSTALL_SESSION_TIMEOUT_MS,
        resources: { vcpus: 1 },
      });
    },
  },
): Promise<OfflineInstallReport> {
  const startedAt = Date.now();
  let repository: string;
  let commitSha: string;
  try {
    repository = parseRepositoryTarget(input.repository).canonical;
    commitSha = input.commitSha.toLowerCase();
  } catch {
    return blocked(input, input.repository, "The repository target is invalid.", Date.now() - startedAt);
  }

  if (
    !/^[a-f0-9]{40}$/i.test(input.commitSha) ||
    !/^[a-f0-9]{64}$/i.test(input.planId) ||
    typeof input.bundleId !== "string" ||
    input.bundleId.length === 0 ||
    input.bundleId.length > 256
  ) {
    return blocked(input, repository, "The immutable commit, plan ID, or artifact bundle identifier is invalid.", Date.now() - startedAt);
  }

  const validation = validateWorkspaceFiles(repository, input.files);
  if (validation.reason) {
    return blocked(input, repository, validation.reason, Date.now() - startedAt);
  }

  const manifestFile = input.files.find((file) => file.path === "package.json");
  const lockfileFile = input.files.find((file) => file.path === "package-lock.json");
  if (!manifestFile || !lockfileFile) {
    return blocked(input, repository, "The staged package.json and package-lock.json are both required.", Date.now() - startedAt);
  }

  const source = {
    manifest: {
      repository,
      path: "package.json",
      ref: commitSha,
      sizeBytes: validateWorkspaceText(manifestFile.content),
      content: manifestFile.content,
    },
    lockfile: {
      repository,
      path: "package-lock.json",
      ref: commitSha,
      sizeBytes: validateWorkspaceText(lockfileFile.content),
      content: lockfileFile.content,
    },
  };
  const plan = createNpmInstallPlanFromSources(
    { repository, commitSha },
    source,
  );
  if (
    plan.status !== "ready" ||
    !plan.requiresUserApproval ||
    plan.planId !== input.planId.toLowerCase() ||
    plan.lockfileVersion !== 3
  ) {
    return blocked(
      input,
      repository,
      "The staged manifest and lockfile do not exactly match the approved npm v3 dependency plan.",
      Date.now() - startedAt,
    );
  }

  if (!plan.packageManager || !/^npm@\d+\.\d+\.\d+(?:\+.*)?$/.test(plan.packageManager)) {
    return blocked(input, repository, "The approved plan does not pin an exact npm version.", Date.now() - startedAt);
  }
  if (plan.nodeEngine && validRange(plan.nodeEngine) === null) {
    return blocked(input, repository, "The approved plan contains an invalid Node.js engine range.", Date.now() - startedAt);
  }

  let sandbox: OfflineInstallSandbox | undefined;
  let primaryError: unknown;
  let abortRequested = false;
  const onAbort = () => {
    abortRequested = true;
    if (sandbox) void sandbox.stop().catch(() => undefined);
  };

  try {
    throwIfAborted(input.signal);
    sandbox = await dependencies.createSandbox(input.bundleId);
    input.signal?.addEventListener("abort", onAbort, { once: true });
    throwIfAborted(input.signal);

    const bundleBytes = await sandbox.readFileToBuffer({ path: BUNDLE_MANIFEST_PATH });
    if (!bundleBytes) {
      return blocked(input, repository, "The selected snapshot does not contain a dependency bundle manifest.", Date.now() - startedAt);
    }

    let bundle: BundleManifest;
    let offlineLockfile: ReturnType<typeof createOfflineNpmLockfile>;
  let npmCliPath: string;
    try {
      bundle = parseBundleManifest(bundleBytes);
      validateBundleAgainstPlan(bundle, input, repository, commitSha, plan);
      const uniqueDigests = [...new Set([
        ...bundle.artifacts.map((artifact) => artifact.sha256),
        bundle.toolchain.npmCli.sha256,
      ])];
      for (const digest of uniqueDigests) {
        const artifactPath = `${PROJECT_ROOT}/.engineering-director/artifacts/${digest}.tgz`;
        const verification = await runBoundedCommand(sandbox, {
          cmd: "sha256sum",
          args: [artifactPath],
          cwd: PROJECT_ROOT,
          timeoutMs: ARTIFACT_VERIFY_TIMEOUT_MS,
        });
        if (
          verification.exitCode !== 0 ||
          verification.stdout.trim().split(/\s+/)[0] !== digest
        ) {
          throw new Error("A stored artifact blob does not match its content-addressed SHA-256 path.");
        }
      }
      offlineLockfile = createOfflineNpmLockfile(
        lockfileFile.content,
        bundle.artifacts.map((artifact) => ({
          packageKey: artifact.packageKey,
          sha256: artifact.sha256,
        })),
      );
      if (
        offlineLockfile.packageCount !== plan.packageCount ||
        offlineLockfile.sourceLockfileSha256 !== plan.packageLockSha256
      ) {
        throw new Error("The offline lockfile rewrite did not preserve the approved dependency graph.");
      }

      const extraction = await runBoundedCommand(sandbox, {
        cmd: "node",
        args: [
          `${PROJECT_ROOT}/.engineering-director/preflight/npm-cli-extract-cli.mjs`,
          bundle.toolchain.npmCli.sha256,
          bundle.toolchain.npmCli.version,
          bundle.toolchain.npmCli.nodeEngine,
        ],
        cwd: PROJECT_ROOT,
        env: NPM_INSTALL_ENV,
        timeoutMs: NPM_CLI_EXTRACTION_TIMEOUT_MS,
      });
      if (extraction.exitCode !== 0) {
        throw new Error("The verified npm CLI archive could not be safely extracted in the isolated microVM.");
      }
      npmCliPath = parseNpmCliExtractionReport(
        extraction.stdout,
        bundle.toolchain.npmCli,
      );
    } catch {
      return blocked(
        input,
        repository,
        "The stored dependency bundle is invalid or does not match the approved immutable source plan.",
        Date.now() - startedAt,
      );
    }

    const projectFiles = input.files.map((file) => ({
      path: `project/${file.path}`,
      content: Buffer.from(
        file.path === "package-lock.json" ? offlineLockfile.content : file.content,
        "utf8",
      ),
    }));
    await sandbox.writeFiles(projectFiles);
    const transferredBytes = validation.bytes -
      Buffer.byteLength(lockfileFile.content, "utf8") +
      Buffer.byteLength(offlineLockfile.content, "utf8");

    throwIfAborted(input.signal);
    if (abortRequested) throw new Error("The isolated npm install was cancelled.");

    const nodeCommand = await runBoundedCommand(sandbox, {
      cmd: "node",
      args: ["--version"],
      cwd: PROJECT_ROOT,
      timeoutMs: VERSION_COMMAND_TIMEOUT_MS,
    });
    const nodeVersion = valid(nodeCommand.stdout.trim());
    if (nodeCommand.exitCode !== 0 || !nodeVersion) {
      return blocked(
        input,
        repository,
        "The selected snapshot does not provide a valid Node.js runtime.",
        Date.now() - startedAt,
      );
    }

    const npmCli = bundle.toolchain.npmCli;
    if (!satisfies(nodeVersion, npmCli.nodeEngine)) {
      return blocked(
        input,
        repository,
        `The sandbox Node.js version (${nodeVersion}) does not satisfy the npm CLI engine range.`,
        Date.now() - startedAt,
      );
    }
    if (plan.nodeEngine && !satisfies(nodeVersion, plan.nodeEngine)) {
      return blocked(
        input,
        repository,
        `The sandbox Node.js version (${nodeVersion}) does not satisfy the approved engine range.`,
        Date.now() - startedAt,
      );
    }

    const npmCliVersionCommand = await runBoundedCommand(sandbox, {
      cmd: "node",
      args: [npmCliPath, "--version"],
      cwd: PROJECT_ROOT,
      env: NPM_INSTALL_ENV,
      timeoutMs: VERSION_COMMAND_TIMEOUT_MS,
    });
    const npmVersion = valid(npmCliVersionCommand.stdout.trim());
    if (
      npmCliVersionCommand.exitCode !== 0 ||
      !npmVersion ||
      npmVersion !== npmCli.version
    ) {
      return blocked(
        input,
        repository,
        "The extracted npm CLI version does not match the exact approved packageManager pin.",
        Date.now() - startedAt,
      );
    }

    throwIfAborted(input.signal);
    const install = await runBoundedCommand(sandbox, {
      cmd: "node",
      args: [
        npmCliPath,
        "ci",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-progress",
      ],
      cwd: PROJECT_ROOT,
      env: NPM_INSTALL_ENV,
      timeoutMs: NPM_INSTALL_COMMAND_TIMEOUT_MS,
    });
    if (install.exitCode !== 0) {
      return failed(
        input,
        repository,
        "The offline npm installation failed. Lifecycle scripts remained disabled and network access remained blocked.",
        Date.now() - startedAt,
        {
          packageCount: plan.packageCount,
          installScriptPackageCount: plan.installScriptPackageCount,
          rootLifecycleScriptsSkipped: plan.rootLifecycleScripts,
          warnings: [
            ...(plan.installScriptPackageCount > 0
              ? ["Package lifecycle scripts were disabled; packages that require generated native artifacts may not function."]
              : []),
            ...(plan.rootLifecycleScripts.length > 0
              ? ["Root package lifecycle scripts were skipped."]
              : []),
          ],
          filesTransferred: input.files.length,
          bytesTransferred: transferredBytes,
          nodeVersion,
          npmVersion,
          installExitCode: install.exitCode,
          installStdout: install.stdout,
          installStderr: install.stderr,
          installOutputTruncated: install.stdoutTruncated || install.stderrTruncated,
        },
      );
    }

    throwIfAborted(input.signal);
    const tests = await runBoundedCommand(sandbox, {
      cmd: "node",
      args: ["--test", "--test-reporter=dot"],
      cwd: PROJECT_ROOT,
      env: NPM_INSTALL_ENV,
      timeoutMs: NODE_TEST_COMMAND_TIMEOUT_MS,
    });

    return {
      status: tests.exitCode === 0 ? "passed" : "failed",
      repository,
      commitSha,
      planId: input.planId.toLowerCase(),
      bundleId: input.bundleId,
      packageCount: plan.packageCount,
      installScriptPackageCount: plan.installScriptPackageCount,
      rootLifecycleScriptsSkipped: plan.rootLifecycleScripts,
      warnings: [
        ...(plan.installScriptPackageCount > 0
          ? ["Package lifecycle scripts were disabled; packages that require generated native artifacts may not function."]
          : []),
        ...(plan.rootLifecycleScripts.length > 0
          ? ["Root package lifecycle scripts were skipped."]
          : []),
      ],
      filesTransferred: input.files.length,
      bytesTransferred: transferredBytes,
      nodeVersion,
      npmVersion,
      installExitCode: install.exitCode,
      testExitCode: tests.exitCode,
      installStdout: install.stdout,
      installStderr: install.stderr,
      testStdout: tests.stdout,
      testStderr: tests.stderr,
      installOutputTruncated: install.stdoutTruncated || install.stderrTruncated,
      testOutputTruncated: tests.stdoutTruncated || tests.stderrTruncated,
      durationMs: Date.now() - startedAt,
      ...(tests.exitCode === 0 ? {} : {
        reason: "Dependencies installed offline, but Node's built-in test suite exited unsuccessfully.",
      }),
    };
  } catch (error) {
    primaryError = error;
    return failed(
      input,
      repository,
      error instanceof Error && error.name === "AbortError"
        ? "The isolated npm installation was cancelled."
        : "The isolated npm installation could not complete because a sandbox, bundle, or validation step failed.",
      Date.now() - startedAt,
    );
  } finally {
    input.signal?.removeEventListener("abort", onAbort);
    if (sandbox) {
      try {
        await sandbox.stop();
      } catch (cleanupError) {
        if (primaryError === undefined) {
          throw new Error("The isolated npm install sandbox could not be stopped after execution.", {
            cause: cleanupError,
          });
        }
      }
    }
  }
}
