import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { Sandbox } from "@vercel/sandbox";
import { satisfies, valid, validRange } from "semver";

const TOOLCHAIN_DIRECTORY = "/vercel/sandbox/.engineering-director-toolchain";
const TOOLCHAIN_PACKAGE_JSON = `${TOOLCHAIN_DIRECTORY}/package.json`;
const TOOLCHAIN_LOCKFILE = `${TOOLCHAIN_DIRECTORY}/package-lock.json`;
const TOOLCHAIN_NPM_CLI = `${TOOLCHAIN_DIRECTORY}/node_modules/npm/bin/npm-cli.js`;
const BUNDLE_MANIFEST = "/vercel/sandbox/project/.engineering-director/bundle-manifest.json";
const TOOLCHAIN_MANIFEST = "/vercel/sandbox/project/.engineering-director/npm-toolchain.json";
const TOOLCHAIN_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_TOOLCHAIN_LOCK_BYTES = 2 * 1024 * 1024;
const MAX_TOOLCHAIN_OUTPUT_BYTES = 16 * 1024;

export interface NpmToolchainSandbox {
  writeFiles(files: Array<{ path: string; content: Buffer }>): Promise<void>;
  readFileToBuffer(input: { path: string }): Promise<Buffer | null>;
  runCommand(options: {
    cmd: string;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
    stdout?: Writable;
    stderr?: Writable;
  }): Promise<{ exitCode: number }>;
  snapshot(): Promise<{ snapshotId: string }>;
  stop(): Promise<unknown>;
}

export interface NpmToolchainDependencies {
  createSandbox(sourceBundleId: string): Promise<NpmToolchainSandbox>;
}

export interface NpmToolchainSnapshotInput {
  sourceBundleId: string;
  repository: string;
  commitSha: string;
  planId: string;
  packageManager: string;
  nodeEngine: string | null;
  signal?: AbortSignal;
}

export type NpmToolchainSnapshotResult =
  | {
      status: "prepared";
      sourceBundleId: string;
      toolchainSnapshotId: string;
      npmVersion: string;
      nodeVersion: string;
      toolchainLockfileSha256: string;
      toolchainLockfileBytes: number;
    }
  | {
      status: "blocked" | "failed";
      sourceBundleId: string;
      reason: string;
    };

interface BoundedOutput {
  stream: Writable;
  text(): string;
  truncated(): boolean;
}

function boundedOutput(limit: number): BoundedOutput {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let truncated = false;
  const stream = new Writable({
    write(chunk: Buffer | string, encoding, callback) {
      const buffer = Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(chunk, encoding);
      const remaining = Math.max(0, limit - bytes);
      if (remaining > 0) {
        const accepted = buffer.subarray(0, remaining);
        chunks.push(accepted);
        bytes += accepted.byteLength;
      }
      if (buffer.byteLength > remaining) truncated = true;
      callback();
    },
  });
  return {
    stream,
    text: () => Buffer.concat(chunks).toString("utf8"),
    truncated: () => truncated,
  };
}

async function runCommand(
  sandbox: NpmToolchainSandbox,
  command: { cmd: string; args: string[]; cwd: string; env?: Record<string, string> },
): Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }> {
  const stdout = boundedOutput(MAX_TOOLCHAIN_OUTPUT_BYTES);
  const stderr = boundedOutput(MAX_TOOLCHAIN_OUTPUT_BYTES);
  const result = await sandbox.runCommand({
    ...command,
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  return {
    exitCode: result.exitCode,
    stdout: stdout.text(),
    stderr: stderr.text(),
    truncated: stdout.truncated() || stderr.truncated(),
  };
}

function npmVersionFromPackageManager(packageManager: string): string | undefined {
  const match = /^npm@(\d+\.\d+\.\d+)(?:\+.*)?$/.exec(packageManager);
  return match?.[1];
}

function abortError(): Error {
  const error = new Error("npm toolchain provisioning was cancelled.");
  error.name = "AbortError";
  return error;
}

const TOOLCHAIN_ENV = {
  HOME: "/tmp/engineering-director-toolchain-home",
  NPM_CONFIG_USERCONFIG: "/dev/null",
  npm_config_cache: "/tmp/engineering-director-toolchain-cache",
  npm_config_registry: "https://registry.npmjs.org/",
  npm_config_ignore_scripts: "true",
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
  npm_config_fetch_retries: "0",
  npm_config_engine_strict: "true",
};

export async function prepareNpmToolchainSnapshot(
  input: NpmToolchainSnapshotInput,
  dependencies: NpmToolchainDependencies = {
    createSandbox: async (sourceBundleId) => {
      if (process.env.VERCEL !== "1") {
        throw new Error("npm toolchain provisioning is available only in the hosted Vercel runtime.");
      }
      return Sandbox.create({
        source: { type: "snapshot", snapshotId: sourceBundleId },
        persistent: false,
        networkPolicy: { allow: ["registry.npmjs.org"] },
        timeout: TOOLCHAIN_TIMEOUT_MS,
        resources: { vcpus: 1 },
      });
    },
  },
): Promise<NpmToolchainSnapshotResult> {
  const npmVersion = npmVersionFromPackageManager(input.packageManager);
  if (!npmVersion) {
    return {
      status: "blocked",
      sourceBundleId: input.sourceBundleId,
      reason: "The project does not declare an exact npm packageManager version.",
    };
  }
  if (input.nodeEngine && validRange(input.nodeEngine) === null) {
    return {
      status: "blocked",
      sourceBundleId: input.sourceBundleId,
      reason: "The project declares an invalid Node.js engine range.",
    };
  }

  let sandbox: NpmToolchainSandbox | undefined;
  let snapshotCreated = false;
  const onAbort = () => {
    if (sandbox) void sandbox.stop().catch(() => undefined);
  };

  try {
    if (input.signal?.aborted) throw abortError();
    sandbox = await dependencies.createSandbox(input.sourceBundleId);
    input.signal?.addEventListener("abort", onAbort, { once: true });
    if (input.signal?.aborted) throw abortError();

    const nodeCommand = await runCommand(sandbox, {
      cmd: "node",
      args: ["--version"],
      cwd: "/vercel/sandbox",
    });
    const nodeVersion = valid(nodeCommand.stdout.trim());
    if (nodeCommand.exitCode !== 0 || !nodeVersion) {
      return {
        status: "blocked",
        sourceBundleId: input.sourceBundleId,
        reason: "The toolchain sandbox does not provide a valid Node.js runtime.",
      };
    }
    if (input.nodeEngine && !satisfies(nodeVersion, input.nodeEngine)) {
      return {
        status: "blocked",
        sourceBundleId: input.sourceBundleId,
        reason: `The Node 24 sandbox image (${nodeVersion}) does not satisfy the project's engines.node range.`,
      };
    }

    const bundleBytes = await sandbox.readFileToBuffer({ path: BUNDLE_MANIFEST });
    if (!bundleBytes || bundleBytes.byteLength === 0 || bundleBytes.byteLength > 256 * 1024) {
      return {
        status: "blocked",
        sourceBundleId: input.sourceBundleId,
        reason: "The source dependency bundle is missing a valid bounded manifest.",
      };
    }
    let bundleManifest: unknown;
    try {
      bundleManifest = JSON.parse(bundleBytes.toString("utf8"));
    } catch {
      return {
        status: "blocked",
        sourceBundleId: input.sourceBundleId,
        reason: "The source dependency bundle manifest is not valid JSON.",
      };
    }
    if (
      typeof bundleManifest !== "object" ||
      bundleManifest === null ||
      Array.isArray(bundleManifest) ||
      !("schemaVersion" in bundleManifest) ||
      bundleManifest.schemaVersion !== 1 ||
      !("repository" in bundleManifest) ||
      bundleManifest.repository !== input.repository ||
      !("commitSha" in bundleManifest) ||
      bundleManifest.commitSha !== input.commitSha.toLowerCase() ||
      !("planId" in bundleManifest) ||
      bundleManifest.planId !== input.planId.toLowerCase() ||
      !("packageManager" in bundleManifest) ||
      bundleManifest.packageManager !== input.packageManager ||
      !("nodeEngine" in bundleManifest) ||
      bundleManifest.nodeEngine !== input.nodeEngine
    ) {
      return {
        status: "blocked",
        sourceBundleId: input.sourceBundleId,
        reason: "The source dependency bundle does not match the immutable npm plan and runtime requirements.",
      };
    }

    const packageJson = JSON.stringify({
      name: "engineering-director-npm-toolchain",
      version: "1.0.0",
      private: true,
      dependencies: { npm: npmVersion },
    });
    await sandbox.writeFiles([{
      path: ".engineering-director-toolchain/package.json",
      content: Buffer.from(packageJson, "utf8"),
    }]);

    const install = await runCommand(sandbox, {
      cmd: "npm",
      args: [
        "install",
        "--prefix",
        TOOLCHAIN_DIRECTORY,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-progress",
      ],
      cwd: "/vercel/sandbox",
      env: TOOLCHAIN_ENV,
    });
    if (install.exitCode !== 0) {
      return {
        status: "failed",
        sourceBundleId: input.sourceBundleId,
        reason: "The exact npm CLI could not be provisioned from the allow-listed npm registry. No lifecycle scripts were enabled.",
      };
    }

    if (input.signal?.aborted) throw abortError();
    const npmCommand = await runCommand(sandbox, {
      cmd: "node",
      args: [TOOLCHAIN_NPM_CLI, "--version"],
      cwd: "/vercel/sandbox",
      env: TOOLCHAIN_ENV,
    });
    const installedNpmVersion = valid(npmCommand.stdout.trim());
    if (npmCommand.exitCode !== 0 || installedNpmVersion !== npmVersion) {
      return {
        status: "failed",
        sourceBundleId: input.sourceBundleId,
        reason: "The provisioned npm CLI version does not match the project's exact packageManager pin.",
      };
    }

    const lockfile = await sandbox.readFileToBuffer({ path: TOOLCHAIN_LOCKFILE });
    if (
      !lockfile ||
      lockfile.byteLength === 0 ||
      lockfile.byteLength > MAX_TOOLCHAIN_LOCK_BYTES
    ) {
      return {
        status: "failed",
        sourceBundleId: input.sourceBundleId,
        reason: "The npm toolchain lockfile is missing or exceeds its size limit.",
      };
    }

    let parsedLockfile: unknown;
    try {
      parsedLockfile = JSON.parse(lockfile.toString("utf8"));
    } catch {
      return {
        status: "failed",
        sourceBundleId: input.sourceBundleId,
        reason: "The npm toolchain lockfile is not valid JSON.",
      };
    }
    if (
      typeof parsedLockfile !== "object" ||
      parsedLockfile === null ||
      Array.isArray(parsedLockfile) ||
      !("lockfileVersion" in parsedLockfile) ||
      parsedLockfile.lockfileVersion !== 3
    ) {
      return {
        status: "failed",
        sourceBundleId: input.sourceBundleId,
        reason: "The npm toolchain lockfile does not use the supported v3 format.",
      };
    }

    const toolchainLockfileSha256 = createHash("sha256").update(lockfile).digest("hex");
    const manifest = {
      schemaVersion: 1,
      sourceBundleId: input.sourceBundleId,
      repository: input.repository,
      commitSha: input.commitSha.toLowerCase(),
      planId: input.planId.toLowerCase(),
      packageManager: input.packageManager,
      npmVersion,
      nodeVersion,
      nodeEngine: input.nodeEngine,
      npmCliPath: TOOLCHAIN_NPM_CLI,
      lockfilePath: TOOLCHAIN_LOCKFILE,
      toolchainLockfileSha256,
      toolchainLockfileBytes: lockfile.byteLength,
    };
    await sandbox.writeFiles([{
      path: "project/.engineering-director/npm-toolchain.json",
      content: Buffer.from(JSON.stringify(manifest), "utf8"),
    }]);

    if (input.signal?.aborted) throw abortError();
    const snapshot = await sandbox.snapshot();
    snapshotCreated = true;
    if (
      typeof snapshot.snapshotId !== "string" ||
      snapshot.snapshotId.length === 0 ||
      snapshot.snapshotId.length > 256
    ) {
      return {
        status: "failed",
        sourceBundleId: input.sourceBundleId,
        reason: "The toolchain snapshot operation returned an invalid snapshot identifier.",
      };
    }

    return {
      status: "prepared",
      sourceBundleId: input.sourceBundleId,
      toolchainSnapshotId: snapshot.snapshotId,
      npmVersion,
      nodeVersion,
      toolchainLockfileSha256,
      toolchainLockfileBytes: lockfile.byteLength,
    };
  } catch (error) {
    return {
      status: "failed",
      sourceBundleId: input.sourceBundleId,
      reason: error instanceof Error && error.name === "AbortError"
        ? "npm toolchain provisioning was cancelled."
        : "npm toolchain provisioning failed inside the restricted registry-only microVM.",
    };
  } finally {
    input.signal?.removeEventListener("abort", onAbort);
    if (sandbox && !snapshotCreated) {
      await sandbox.stop().catch(() => undefined);
    }
  }
}
