import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { Sandbox } from "@vercel/sandbox";
import { satisfies, valid, validRange } from "semver";
import { createNpmInstallPlanFromSources } from "./npm-install-plan-service.js";
import { createOfflineNpmLockfile } from "./npm-offline-lockfile.js";
import {
  isSensitiveWorkspacePath,
  isNodeTestFile,
  containsHighConfidenceSecret,
  MAX_ISOLATED_TEST_BYTES,
  MAX_ISOLATED_TEST_FILES,
  MAX_ISOLATED_TEST_OUTPUT_BYTES,
} from "./isolated-node-tests.js";
import {
  validateWorkspaceText,
  workspaceFilePath,
} from "./workspace-path.js";
import type { NpmInstallPlanPackage } from "./npm-install-plan.js";

const PROJECT_ROOT = "/vercel/sandbox/project";
const BUNDLE_MANIFEST_PATH = `${PROJECT_ROOT}/.engineering-director/bundle-manifest.json`;
const INSTALL_SESSION_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_NPM_BUNDLE_PACKAGES = 100;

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

interface BundleManifest {
  schemaVersion: 1;
  repository: string;
  commitSha: string;
  planId: string;
  packageJsonSha256: string;
  packageLockSha256: string;
  packageManager: string;
  nodeEngine: string | null;
  artifactCount: number;
  compressedBytes: number;
  expandedBytes: number;
  artifacts: BundleArtifact[];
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
  reason: string,
  durationMs: number,
): OfflineInstallReport {
  return {
    status: "blocked",
    repository: input.repository,
    commitSha: input.commitSha,
    planId: input.planId,
    bundleId: input.bundleId,
    packageCount: 0,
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
  if (bytes.byteLength === 0 || bytes.byteLength > 256 * 1024) {
    throw new Error("The dependency bundle manifest is empty or exceeds its size limit.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("The dependency bundle manifest is not valid JSON.");
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.artifacts)) {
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
  if (
    parsed.nodeEngine !== null &&
    typeof parsed.nodeEngine !== "string"
  ) {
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

  if (
    parsed.artifactCount !== artifacts.length ||
    artifacts.length > MAX_NPM_BUNDLE_PACKAGES ||
    artifacts.some((artifact) =>
      artifact.compressedBytes <= 0 ||
      artifact.compressedBytes > 50 * 1024 * 1024 ||
      artifact.expandedBytes <= 0 ||
      artifact.expandedBytes > 100 * 1024 * 1024
    ) ||
    artifacts.reduce((total, artifact) => total + artifact.compressedBytes, 0) !== parsed.compressedBytes ||
    artifacts.reduce((total, artifact) => total + artifact.expandedBytes, 0) !== parsed.expandedBytes
  ) {
    throw new Error("The dependency bundle manifest exceeds limits or has inconsistent totals.");
  }

  return parsed as unknown as BundleManifest;
}

function validateBundleAgainstPlan(
  bundle: BundleManifest,
  input: OfflineInstallInput,
  plan: ReturnType<typeof createNpmInstallPlanFromSources>,
): void {
  if (
    bundle.repository !== input.repository ||
    bundle.commitSha !== input.commitSha ||
    bundle.planId !== input.planId ||
    bundle.packageJsonSha256 !== plan.packageJsonSha256 ||
    bundle.packageLockSha256 !== plan.packageLockSha256 ||
    bundle.packageManager !== plan.packageManager ||
    bundle.nodeEngine !== plan.nodeEngine ||
    bundle.artifactCount !== plan.packageCount ||
    bundle.artifacts.length !== plan.packages.length
  ) {
    throw new Error("The stored dependency bundle does not match the approved immutable source plan.");
  }

  const artifacts = new Map(bundle.artifacts.map((artifact) => [artifact.packageKey, artifact]));
  if (artifacts.size !== bundle.artifacts.length) {
    throw new Error("The dependency bundle contains duplicate package keys.");
  }
  for (const planned of plan.packages as NpmInstallPlanPackage[]) {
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

function makeReport(
  input: OfflineInstallInput,
  values: Partial<OfflineInstallReport>,
  durationMs: number,
): OfflineInstallReport {
  return {
    status: "failed",
    repository: input.repository,
    commitSha: input.commitSha,
    planId: input.planId,
    bundleId: input.bundleId,
    packageCount: 0,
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
    ...values,
  };
}

export async function installNpmDependenciesInIsolatedSandbox(
  input: OfflineInstallInput,
  dependencies: OfflineInstallDependencies = {
    createSandbox: async (snapshotId) => Sandbox.create({
      source: { type: "snapshot", snapshotId },
      persistent: false,
      networkPolicy: "deny-all",
      timeout: INSTALL_SESSION_TIMEOUT_MS,
      resources: { vcpus: 1 },
    }),
  },
): Promise<OfflineInstallReport> {
  const startedAt = Date.now();
  if (
    !/^[a-f0-9]{40}$/i.test(input.commitSha) ||
    !/^[a-f0-9]{64}$/i.test(input.planId) ||
    typeof input.bundleId !== "string" ||
    input.bundleId.length === 0 ||
    input.bundleId.length > 256
  ) {
    return blocked(input, "The immutable commit, plan ID, or artifact bundle identifier is invalid.", Date.now() - startedAt);
  }

  const validation = validateWorkspaceFiles(input.repository, input.files);
  if (validation.reason) {
    return blocked(input, validation.reason, Date.now() - startedAt);
  }

  const manifestFile = input.files.find((file) => file.path === "package.json");
  const lockfileFile = input.files.find((file) => file.path === "package-lock.json");
  if (!manifestFile || !lockfileFile) {
    return blocked(input, "The staged package.json and package-lock.json are both required.", Date.now() - startedAt);
  }

  const source = {
    manifest: {
      repository: input.repository,
      path: "package.json",
      ref: input.commitSha.toLowerCase(),
      sizeBytes: validateWorkspaceText(manifestFile.content),
      content: manifestFile.content,
    },
    lockfile: {
      repository: input.repository,
      path: "package-lock.json",
      ref: input.commitSha.toLowerCase(),
      sizeBytes: validateWorkspaceText(lockfileFile.content),
      content: lockfileFile.content,
    },
  };
  const plan = createNpmInstallPlanFromSources(
    { repository: input.repository, commitSha: input.commitSha },
    source,
  );
  if (
    plan.status !== "ready" ||
    plan.planId !== input.planId.toLowerCase() ||
    plan.lockfileVersion !== 3
  ) {
    return blocked(
      input,
      "The staged manifest and lockfile do not exactly match the approved npm v3 dependency plan.",
      Date.now() - startedAt,
    );
  }

  if (!plan.packageManager || !/^npm@\d+\.\d+\.\d+(?:\+.*)?$/.test(plan.packageManager)) {
    return blocked(input, "The approved plan does not pin an exact npm version.", Date.now() - startedAt);
  }
  if (plan.nodeEngine && validRange(plan.nodeEngine) === null) {
    return blocked(input, "The approved plan contains an invalid Node.js engine range.", Date.now() - startedAt);
  }

  const offline = createOfflineNpmLockfile(
    lockfileFile.content,
    plan.packages.map((item) => ({
      packageKey: item.packageKey,
      sha256: "",
    })),
  );
  void offline;
  return blocked(
    input,
    "Internal installer setup is incomplete: the approved bundle manifest must supply verified artifact digests before sandbox installation.",
    Date.now() - startedAt,
  );
}
