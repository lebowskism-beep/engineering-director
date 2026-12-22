import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  beginVercelNpmBundleTransaction,
  type VercelNpmSandbox,
  type VercelNpmSandboxCommandResult,
} from "./vercel-npm-bundle-transaction.js";
import type { NpmTarballPreflightReport } from "./npm-tarball-preflight.js";

function report(input: {
  name: string;
  version: string;
  sha256: string;
  compressedBytes: number;
}): NpmTarballPreflightReport {
  return {
    packageName: input.name,
    packageVersion: input.version,
    sha256: input.sha256,
    compressedBytes: input.compressedBytes,
    expandedBytes: 512,
    expandedFileBytes: 256,
    entryCount: 2,
    fileCount: 1,
    directoryCount: 1,
    maxPathDepth: 2,
  };
}

function setup(options: {
  reportOverride?: (value: NpmTarballPreflightReport) => NpmTarballPreflightReport;
  exitCode?: number;
} = {}) {
  const written: Array<{ path: string; content: Buffer }> = [];
  const directories: string[] = [];
  const commands: Array<{ cmd: string; args: string[]; cwd: string; timeoutMs: number }> = [];
  const snapshots = vi.fn(async () => ({ snapshotId: "snapshot-bundle-001" }));
  const stop = vi.fn(async () => undefined);
  let commandReport: NpmTarballPreflightReport | undefined;

  const sandbox: VercelNpmSandbox = {
    mkDir: vi.fn(async (path) => { directories.push(path); }),
    writeFiles: vi.fn(async (files) => { written.push(...files); }),
    runCommand: vi.fn(async (input) => {
      commands.push(input);
      const result: VercelNpmSandboxCommandResult = {
        exitCode: options.exitCode ?? 0,
        stdout: async () => JSON.stringify(commandReport),
        stderr: async () => "preflight rejected",
      };
      return result;
    }),
    snapshot: snapshots,
    stop,
  };

  const createSandbox = vi.fn(async () => sandbox);
  const loadRuntimeFiles = vi.fn(async () => [{
    path: "/vercel/sandbox/project/.engineering-director/preflight/runtime.mjs",
    content: Buffer.from("trusted runtime"),
  }]);

  return {
    sandbox,
    written,
    directories,
    commands,
    snapshots,
    stop,
    createSandbox,
    loadRuntimeFiles,
    setReport(value: NpmTarballPreflightReport) {
      commandReport = options.reportOverride?.(value) ?? value;
    },
  };
}

const npmCliBytes = Buffer.from("verified npm CLI archive bytes");
const npmCliSha256 = createHash("sha256").update(npmCliBytes).digest("hex");
const npmCliIntegrity = `sha512-${createHash("sha512").update(npmCliBytes).digest("base64")}`;

const transactionInput = {
  repository: "example-owner/example-repo",
  commitSha: "a".repeat(40),
  planId: "b".repeat(64),
  packageJsonSha256: "c".repeat(64),
  packageLockSha256: "d".repeat(64),
  packageManager: "npm@10.8.2",
  nodeEngine: ">=20",
  expectedPackageCount: 1,
  expectedToolchainArtifactCount: 1 as const,
  npmCliVersion: "10.8.2",
  npmCliNodeEngine: "^18.17.0 || >=20.5.0",
  npmCliTarballUrl: "https://registry.npmjs.org/npm/-/npm-10.8.2.tgz",
  npmCliIntegrity,
  npmCliSha256,
  maxCompressedBytes: 200 * 1024 * 1024,
  maxExpandedBytes: 500 * 1024 * 1024,
};

describe("beginVercelNpmBundleTransaction", () => {
  it("stages verified artifacts in a no-network sandbox and commits an immutable snapshot", async () => {
    const fixture = setup();
    const bytes = Buffer.from("verified npm archive bytes");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    fixture.setReport(report({
      name: "npm",
      version: "10.8.2",
      sha256: npmCliSha256,
      compressedBytes: npmCliBytes.byteLength,
    }));

    const { transaction } = await beginVercelNpmBundleTransaction(
      transactionInput,
      fixture,
    );
    await transaction.stageToolchainArtifact({
      name: "npm",
      version: "10.8.2",
      nodeEngine: transactionInput.npmCliNodeEngine,
      tarballUrl: transactionInput.npmCliTarballUrl,
      integrity: npmCliIntegrity,
      sha256: npmCliSha256,
      bytes: npmCliBytes,
    });
    fixture.setReport(report({
      name: "alpha",
      version: "1.0.0",
      sha256,
      compressedBytes: bytes.byteLength,
    }));
    const staged = await transaction.stageVerifiedArtifact({
      packageKey: "node_modules/alpha",
      name: "alpha",
      version: "1.0.0",
      sha256,
      bytes,
      hasInstallScript: true,
    });

    expect(staged).toMatchObject({ packageName: "alpha", packageVersion: "1.0.0", expandedBytes: 512 });
    expect(fixture.createSandbox).toHaveBeenCalledOnce();
    expect(fixture.loadRuntimeFiles).toHaveBeenCalledOnce();
    expect(fixture.directories).toContain("project/.engineering-director/artifacts");
    expect(fixture.commands).toHaveLength(2);
    expect(fixture.commands.every((command) => command.cmd === "node" && command.timeoutMs === 30_000)).toBe(true);
    expect(fixture.written.some((file) => file.path.endsWith(`${sha256}.tgz`))).toBe(true);

    const receipt = await transaction.commit();
    expect(receipt).toEqual({
      bundleId: "snapshot-bundle-001",
      artifactCount: 1,
      toolchainArtifactCount: 1,
      compressedBytes: bytes.byteLength + npmCliBytes.byteLength,
      expandedBytes: 1_024,
    });
    expect(fixture.snapshots).toHaveBeenCalledOnce();
    expect(fixture.stop).not.toHaveBeenCalled();

    const manifestFile = fixture.written.find((file) => file.path.endsWith("bundle-manifest.json"));
    expect(manifestFile).toBeDefined();
    const manifest = JSON.parse(manifestFile!.content.toString("utf8"));
    expect(manifest.artifacts[0]).toMatchObject({
      packageKey: "node_modules/alpha",
      hasInstallScript: true,
      sha256,
    });
    expect(manifest).toMatchObject({
      schemaVersion: 2,
      toolchainArtifactCount: 1,
      toolchain: {
        npmCli: {
          name: "npm",
          version: "10.8.2",
          sha256: npmCliSha256,
          integrity: npmCliIntegrity,
        },
      },
    });
  });

  it("deduplicates identical tarball bytes while retaining each lockfile package record", async () => {
    const fixture = setup();
    const bytes = Buffer.from("shared package bytes");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    fixture.setReport(report({
      name: "npm",
      version: "10.8.2",
      sha256: npmCliSha256,
      compressedBytes: npmCliBytes.byteLength,
    }));
    const { transaction } = await beginVercelNpmBundleTransaction(
      { ...transactionInput, expectedPackageCount: 2 },
      fixture,
    );
    await transaction.stageToolchainArtifact({
      name: "npm",
      version: "10.8.2",
      nodeEngine: transactionInput.npmCliNodeEngine,
      tarballUrl: transactionInput.npmCliTarballUrl,
      integrity: npmCliIntegrity,
      sha256: npmCliSha256,
      bytes: npmCliBytes,
    });
    fixture.setReport(report({
      name: "alpha",
      version: "1.0.0",
      sha256,
      compressedBytes: bytes.byteLength,
    }));
    for (const packageKey of ["node_modules/alpha", "node_modules/nested/node_modules/alpha"]) {
      await transaction.stageVerifiedArtifact({
        packageKey,
        name: "alpha",
        version: "1.0.0",
        sha256,
        bytes,
        hasInstallScript: false,
      });
    }
    const receipt = await transaction.commit();
    expect(receipt.artifactCount).toBe(2);
    expect(receipt.toolchainArtifactCount).toBe(1);
    expect(receipt.expandedBytes).toBe(1_536);
    expect(fixture.commands).toHaveLength(2);
    expect(fixture.written.filter((file) => file.path.endsWith(`${sha256}.tgz`))).toHaveLength(1);
  });

  it("stops the disposable sandbox on rollback", async () => {
    const fixture = setup();
    const { transaction } = await beginVercelNpmBundleTransaction(transactionInput, fixture);
    await transaction.rollback();
    expect(fixture.stop).toHaveBeenCalledOnce();
    expect(fixture.snapshots).not.toHaveBeenCalled();
  });

  it("rejects a failed isolated npm CLI archive preflight", async () => {
    const fixture = setup({ exitCode: 1 });
    fixture.setReport(report({
      name: "npm",
      version: "10.8.2",
      sha256: npmCliSha256,
      compressedBytes: npmCliBytes.byteLength,
    }));
    const { transaction } = await beginVercelNpmBundleTransaction(transactionInput, fixture);
    await expect(transaction.stageToolchainArtifact({
      name: "npm",
      version: "10.8.2",
      nodeEngine: transactionInput.npmCliNodeEngine,
      tarballUrl: transactionInput.npmCliTarballUrl,
      integrity: npmCliIntegrity,
      sha256: npmCliSha256,
      bytes: npmCliBytes,
    })).rejects.toThrow("rejected the artifact");
    await transaction.rollback();
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("stops the VM when the transaction is aborted", async () => {
    const fixture = setup();
    const controller = new AbortController();
    const { transaction } = await beginVercelNpmBundleTransaction(
      { ...transactionInput, signal: controller.signal },
      fixture,
    );
    controller.abort();
    await expect(transaction.stageVerifiedArtifact({
      packageKey: "node_modules/alpha",
      name: "alpha",
      version: "1.0.0",
      sha256: "c".repeat(64),
      bytes: Buffer.from("archive"),
      hasInstallScript: false,
    })).rejects.toThrow("cancelled");
    expect(fixture.stop).toHaveBeenCalledOnce();
  });
});
