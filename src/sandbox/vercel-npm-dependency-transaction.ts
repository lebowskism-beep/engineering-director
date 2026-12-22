import { Sandbox } from "@vercel/sandbox";
import { createHash, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import type { NpmDependencyBundleTransaction } from "./npm-dependency-bundle.js";
import type { AcquiredNpmCliArtifact } from "./npm-cli-acquisition.js";
import type { NpmCliExtractionReport } from "./npm-cli-extract-runner.mjs";
import type { NpmTarballPreflightReport } from "./npm-tarball-preflight.js";
import {
  loadNpmPreflightRuntimeFiles,
  type NpmPreflightRuntimeFile,
} from "./npm-preflight-runtime.js";

const PROJECT_ROOT = "/vercel/sandbox/project";
const PREFLIGHT_CLI_PATH = `${PROJECT_ROOT}/.engineering-director/preflight/npm-tarball-preflight-cli.mjs`;
const NPM_CLI_EXTRACTION_PATH = `${PROJECT_ROOT}/.engineering-director/preflight/npm-cli-extract-cli.mjs`;
const ARTIFACT_DIRECTORY = `${PROJECT_ROOT}/.engineering-director/artifacts`;

export const NPM_ARTIFACT_SANDBOX_TIMEOUT_MS = 300_000;
export const NPM_ARTIFACT_PREFLIGHT_TIMEOUT_MS = 15_000;
export const MAX_NPM_PREFLIGHT_OUTPUT_BYTES = 16_000;

export interface VercelNpmSandboxCreateOptions {
  persistent: false;
  networkPolicy: "deny-all";
  timeout: number;
  resources: { vcpus: 1 };
  signal?: AbortSignal;
}

export interface VercelNpmSandboxCommandOptions {
  cmd: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  stdout: Writable;
  stderr: Writable;
}

export interface VercelNpmArtifactSandbox {
  writeFiles(files: Array<{ path: string; content: Buffer }>): Promise<void>;
  runCommand(options: VercelNpmSandboxCommandOptions): Promise<{ exitCode: number }>;
  delete(): Promise<void>;
}

export interface VercelNpmTransactionDependencies {
  createSandbox(options: VercelNpmSandboxCreateOptions): Promise<VercelNpmArtifactSandbox>;
  loadRuntimeFiles(): Promise<NpmPreflightRuntimeFile[]>;
}

interface BoundedOutput {
  stream: Writable;
  text(): string;
  truncated(): boolean;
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

function isPreflightReport(value: unknown): value is NpmTarballPreflightReport {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const report = value as Record<string, unknown>;
  return (
    typeof report.packageName === "string" &&
    typeof report.packageVersion === "string" &&
    typeof report.sha256 === "string" &&
    typeof report.compressedBytes === "number" &&
    typeof report.expandedBytes === "number" &&
    typeof report.expandedFileBytes === "number" &&
    typeof report.entryCount === "number" &&
    typeof report.fileCount === "number" &&
    typeof report.directoryCount === "number" &&
    typeof report.maxPathDepth === "number"
  );
}

export class VercelNpmDependencyBundleTransaction implements NpmDependencyBundleTransaction {
  readonly bundleId = randomUUID();
  private readonly staged = new Map<string, {
    compressedBytes: number;
    expandedBytes: number;
  }>();
  private committed = false;
  private disposed = false;
  private npmCli: NpmCliExtractionReport | undefined;

  constructor(
    private readonly sandbox: VercelNpmArtifactSandbox,
    private readonly expectedPackageCount: number,
  ) {}

  async stageVerifiedNpmCliArtifact(
    input: AcquiredNpmCliArtifact & { signal?: AbortSignal },
  ): Promise<NpmCliExtractionReport> {
    if (this.committed || this.disposed || this.npmCli) {
      throw new Error("The npm CLI toolchain can only be staged once in an active transaction.");
    }
    if (
      input.name !== "npm" ||
      !/^\\d+\\.\\d+\\.\\d+$/.test(input.version) ||
      input.byteLength !== input.bytes.byteLength ||
      input.byteLength <= 0 ||
      input.byteLength > 50 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(input.sha256) ||
      createHash("sha256").update(input.bytes).digest("hex") !== input.sha256
    ) {
      throw new Error("The npm CLI archive metadata or content digest is invalid.");
    }
    const artifactPath = `${ARTIFACT_DIRECTORY}/${input.sha256}.tgz`;
    await this.sandbox.writeFiles([{
      path: artifactPath,
      content: Buffer.from(input.bytes),
    }]);
    const stdout = boundedOutput(MAX_NPM_PREFLIGHT_OUTPUT_BYTES);
    const stderr = boundedOutput(MAX_NPM_PREFLIGHT_OUTPUT_BYTES);
    const result = await this.sandbox.runCommand({
      cmd: "node",
      args: [NPM_CLI_EXTRACTION_PATH, input.sha256, input.version, input.nodeEngine],
      cwd: PROJECT_ROOT,
      timeoutMs: NPM_ARTIFACT_PREFLIGHT_TIMEOUT_MS,
      signal: input.signal,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    if (result.exitCode !== 0 || stdout.truncated() || stderr.truncated()) {
      throw new Error("The isolated npm CLI extraction preflight failed or exceeded its output limit.");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout.text());
    } catch {
      throw new Error("The isolated npm CLI extraction preflight returned invalid JSON.");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("The isolated npm CLI extraction preflight returned an invalid report.");
    }
    const report = parsed as Record<string, unknown>;
    if (
      report.name !== "npm" ||
      report.version !== input.version ||
      report.nodeEngine !== input.nodeEngine ||
      report.archiveSha256 !== input.sha256 ||
      report.compressedBytes !== input.byteLength ||
      report.cliPath !== "/tmp/engineering-director-npm-cli/bin/npm-cli.js" ||
      !Number.isSafeInteger(report.expandedBytes) ||
      (report.expandedBytes as number) <= 0 ||
      (report.expandedBytes as number) > 100 * 1024 * 1024
    ) {
      throw new Error("The isolated npm CLI extraction report does not match the verified archive.");
    }
    this.npmCli = report as unknown as NpmCliExtractionReport;
    return this.npmCli;
  }

  async stageVerifiedArtifact(input: {
    packageKey: string;
    name: string;
    version: string;
    sha256: string;
    bytes: Uint8Array;
    signal?: AbortSignal;
  }): Promise<NpmTarballPreflightReport> {
    if (this.committed || this.disposed) {
      throw new Error("The npm artifact sandbox transaction is no longer writable.");
    }
    if (
      !input.packageKey ||
      this.staged.has(input.packageKey) ||
      !/^[a-f0-9]{64}$/.test(input.sha256) ||
      input.bytes.byteLength === 0 ||
      input.bytes.byteLength > 50 * 1024 * 1024
    ) {
      throw new Error("The npm artifact staging request is invalid or duplicated.");
    }

    const actualSha256 = createHash("sha256").update(input.bytes).digest("hex");
    if (actualSha256 !== input.sha256) {
      throw new Error("The npm artifact bytes do not match their SHA-256 staging identifier.");
    }

    const artifactPath = `${ARTIFACT_DIRECTORY}/${input.sha256}.tgz`;
    await this.sandbox.writeFiles([{
      path: artifactPath,
      content: Buffer.from(input.bytes),
    }]);

    const stdout = boundedOutput(MAX_NPM_PREFLIGHT_OUTPUT_BYTES);
    const stderr = boundedOutput(MAX_NPM_PREFLIGHT_OUTPUT_BYTES);
    const result = await this.sandbox.runCommand({
      cmd: "node",
      args: [PREFLIGHT_CLI_PATH, artifactPath],
      cwd: PROJECT_ROOT,
      timeoutMs: NPM_ARTIFACT_PREFLIGHT_TIMEOUT_MS,
      signal: input.signal,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    if (
      result.exitCode !== 0 ||
      stdout.truncated() ||
      stderr.truncated()
    ) {
      throw new Error("The isolated npm archive preflight failed or exceeded its output limit.");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout.text());
    } catch {
      throw new Error("The isolated npm archive preflight returned invalid JSON.");
    }
    if (!isPreflightReport(parsed)) {
      throw new Error("The isolated npm archive preflight returned an invalid report.");
    }
    if (
      parsed.sha256 !== input.sha256 ||
      parsed.compressedBytes !== input.bytes.byteLength ||
      parsed.packageName !== input.name ||
      parsed.packageVersion !== input.version
    ) {
      throw new Error("The isolated npm archive identity does not match the immutable lockfile entry.");
    }

    this.staged.set(input.packageKey, {
      compressedBytes: parsed.compressedBytes,
      expandedBytes: parsed.expandedBytes,
    });
    return parsed;
  }

  async commit(): Promise<{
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
  }> {
    if (this.committed || this.disposed) {
      throw new Error("The npm artifact sandbox transaction cannot be committed.");
    }
    if (this.staged.size !== this.expectedPackageCount || !this.npmCli) {
      throw new Error("The npm artifact sandbox transaction is missing packages or the pinned npm CLI toolchain.");
    }

    this.committed = true;
    return {
      bundleId: this.bundleId,
      artifactCount: this.staged.size,
      compressedBytes: [...this.staged.values()].reduce(
        (total, item) => total + item.compressedBytes,
        this.npmCli.compressedBytes,
      ),
      expandedBytes: [...this.staged.values()].reduce(
        (total, item) => total + item.expandedBytes,
        this.npmCli.expandedBytes,
      ),
      npmCli: {
        version: this.npmCli.version,
        nodeEngine: this.npmCli.nodeEngine,
        sha256: this.npmCli.archiveSha256,
        compressedBytes: this.npmCli.compressedBytes,
        expandedBytes: this.npmCli.expandedBytes,
      },
    };
  }

  async rollback(): Promise<void> {
    if (this.committed) {
      throw new Error("The npm artifact sandbox transaction is already committed; use dispose for cleanup.");
    }
    await this.dispose();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    await this.sandbox.delete();
    this.disposed = true;
  }
}

const defaultDependencies: VercelNpmTransactionDependencies = {
  createSandbox: async (options) => {
    const sandbox = await Sandbox.create({
      persistent: options.persistent,
      networkPolicy: options.networkPolicy,
      timeout: options.timeout,
      resources: options.resources,
      signal: options.signal,
    });
    return {
      writeFiles: (files) => sandbox.writeFiles(files),
      runCommand: (command) => sandbox.runCommand(command),
      delete: () => sandbox.delete(),
    };
  },
  loadRuntimeFiles: loadNpmPreflightRuntimeFiles,
};

export async function createVercelNpmDependencyBundleTransaction(
  input: {
    expectedPackageCount: number;
    signal?: AbortSignal;
  },
  dependencies?: VercelNpmTransactionDependencies,
): Promise<VercelNpmDependencyBundleTransaction> {
  if (!dependencies && process.env.VERCEL !== "1") {
    throw new Error("Vercel npm artifact sandbox creation is available only in the hosted Vercel runtime.");
  }
  const resolvedDependencies = dependencies ?? defaultDependencies;
  const sandbox = await resolvedDependencies.createSandbox({
    persistent: false,
    networkPolicy: "deny-all",
    timeout: NPM_ARTIFACT_SANDBOX_TIMEOUT_MS,
    resources: { vcpus: 1 },
    signal: input.signal,
  });

  try {
    const runtimeFiles = await resolvedDependencies.loadRuntimeFiles();
    await sandbox.writeFiles(runtimeFiles);
    return new VercelNpmDependencyBundleTransaction(
      sandbox,
      input.expectedPackageCount,
    );
  } catch (error) {
    try {
      await sandbox.delete();
    } catch {
      throw new Error("The npm archive-preflight sandbox failed to initialize and could not be deleted.", {
        cause: error,
      });
    }
    throw error;
  }
}
