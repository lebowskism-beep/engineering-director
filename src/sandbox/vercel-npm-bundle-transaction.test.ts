import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  beginVercelNpmBundleTransaction,
  type VercelNpmSandbox,
  type VercelNpmSandboxCommandResult,
} from "./vercel-npm-bundle-transaction.js";
import type { NpmCliExtractionReport } from "./npm-cli-extract-runner.mjs";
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
  onSnapshot?: () => void;
} = {}) {
  const written: Array<{ path: string; content: Buffer }> = [];
  const directories: string[] = [];
  const commands: Array<{ cmd: string; args: string[]; cwd: string; timeoutMs: number; signal?: AbortSignal }> = [];
  const snapshots = vi.fn(async (callOptions?: { signal?: AbortSignal }) => {
    void callOptions;
    options.onSnapshot?.();
    return { snapshotId: "snapshot-bundle-001" };
  });
  const stop = vi.fn(async () => undefined);
  let commandReport: NpmTarballPreflightReport | undefined;
  let cliCommandReport: NpmCliExtractionReport | undefined;

  const sandbox: VercelNpmSandbox = {
    mkDir: vi.fn(async (path: string, callOptions?: { signal?: AbortSignal }) => { directories.push(path); void callOptions; }),
    writeFiles: vi.fn(async (files: Array<{ path: string; content: Buffer }>, callOptions?: { signal?: AbortSignal }) => { written.push(...files); void callOptions; }),
    runCommand: vi.fn(async (input) => {
      commands.push(input);
      const result: VercelNpmSandboxCommandResult = {
        exitCode: input.args[0]?.includes("npm-cli-extract-cli.mjs") ? 0 : options.exitCode ?? 0,
        stdout: async () => JSON.stringify(input.args[0]?.includes("npm-cli-extract-cli.mjs") ? cliCommandReport : commandReport),
        stderr: async () => "preflight rejected",
      };
      return result;
    }),
    snapshot: snapshots,
    stop,
  };

  const createSandbox = vi.fn(async (signal?: AbortSignal) => { void signal; return sandbox; });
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
    setCliReport(value: NpmCliExtractionReport) {
      cliCommandReport = value;
    },
  };
}

const npmCliBytes = Buffer.from("verified npm CLI archive bytes");
const npmCliSha256 = createHash("sha256").update(npmCliBytes).digest("hex");
const npmCliNodeEngine = "^18.17.0 || >=20.5.0";

async function stageNpmCli(
  transaction: Awaited<ReturnType<typeof beginVercelNpmBundleTransaction>>["transaction"],
  fixture: ReturnType<typeof setup>,
) {
  fixture.setCliReport({
    name: "npm",
    version: "10.8.2",
    nodeEngine: npmCliNodeEngine,
    cliPath: "/tmp/engineering-director-npm-cli/bin/npm-cli.js",
    archiveSha256: npmCliSha256,
    compressedBytes: npmCliBytes.byteLength,
    expandedBytes: 1_024,
    expandedFileBytes: 512,
    entryCount: 20,
    fileCount: 15,
    directoryCount: 5,
  });
  return transaction.stageVerifiedNpmCliArtifact({
    name: "npm",
    version: "10.8.2",
    nodeEngine: npmCliNodeEngine,
    tarballUrl: "https://registry.npmjs.org/npm/-/npm-10.8.2.tgz",
    integrity: "sha512-fixture",
    integrityAlgorithm: "sha512",
    byteLength: npmCliBytes.byteLength,
    sha256: npmCliSha256,
    bytes: npmCliBytes,
  });
}

const transactionInput = {
  repository: "example-owner/example-repo",
  commitSha: "a".repeat(40),
  planId: "b".repeat(64),
  packageJsonSha256: "c".repeat(64),
  packageLockSha256: "d".repeat(64),
  packageManager: "npm@10.8.2",
  nodeEngine: ">=20",
  expectedPackageCount: 1,
  maxCompressedBytes: 200 * 1024 * 1024,
  maxExpandedBytes: 500 * 1024 * 1024,
};

describe("beginVercelNpmBundleTransaction", () => {
  it("stages verified artifacts in a no-network sandbox and commits an immutable snapshot", async () => {
    const fixture = setup();
    const bytes = Buffer.from("verified npm archive bytes");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    fixture.setReport(report({
      name: "alpha",
      version: "1.0.0",
      sha256,
      compressedBytes: bytes.byteLength,
    }));

    const { transaction } = await beginVercelNpmBundleTransaction(
      transactionInput,
      fixture,
    );
    await stageNpmCli(transaction, fixture);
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
    expect(fixture.commands[0].cmd).toBe("node");
    expect(fixture.commands[0].timeoutMs).toBe(30_000);
    expect(fixture.written.some((file) => file.path.endsWith(`${sha256}.tgz`))).toBe(true);

    const receipt = await transaction.commit();
    expect(receipt).toEqual({
      bundleId: "snapshot-bundle-001",
      artifactCount: 1,
      compressedBytes: bytes.byteLength + npmCliBytes.byteLength,
      expandedBytes: 1_536,
      npmCli: {
        version: "10.8.2",
        nodeEngine: npmCliNodeEngine,
        sha256: npmCliSha256,
        compressedBytes: npmCliBytes.byteLength,
        expandedBytes: 1_024,
      },
    });
    expect(fixture.snapshots).toHaveBeenCalledOnce();
    expect(fixture.stop).toHaveBeenCalledOnce();

    const manifestFile = fixture.written.find((file) => file.path.endsWith("bundle-manifest.json"));
    expect(manifestFile).toBeDefined();
    const manifest = JSON.parse(manifestFile!.content.toString("utf8"));
    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.npmCli).toMatchObject({
      version: "10.8.2",
      sha256: npmCliSha256,
    });
    expect(manifest.artifacts[0]).toMatchObject({
      packageKey: "node_modules/alpha",
      hasInstallScript: true,
      sha256,
    });
  });

  it("deduplicates identical tarball bytes while retaining each lockfile package record", async () => {
    const fixture = setup();
    const bytes = Buffer.from("shared package bytes");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    fixture.setReport(report({
      name: "alpha",
      version: "1.0.0",
      sha256,
      compressedBytes: bytes.byteLength,
    }));

    const { transaction } = await beginVercelNpmBundleTransaction(
      { ...transactionInput, expectedPackageCount: 2 },
      fixture,
    );
    await stageNpmCli(transaction, fixture);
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
    expect(receipt.expandedBytes).toBe(2_048);
    expect(fixture.commands).toHaveLength(2);
    expect(fixture.written.filter((file) => file.path.endsWith(`${sha256}.tgz`))).toHaveLength(1);
  });

  it("does not report a bundle committed when cancellation races snapshot creation", async () => {
    const controller = new AbortController();
    const fixture = setup({ onSnapshot: () => controller.abort() });
    const { transaction } = await beginVercelNpmBundleTransaction(
      { ...transactionInput, signal: controller.signal },
      fixture,
    );
    await stageNpmCli(transaction, fixture);
    const bytes = Buffer.from("verified npm archive bytes");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    fixture.setReport(report({
      name: "alpha",
      version: "1.0.0",
      sha256,
      compressedBytes: bytes.byteLength,
    }));
    await transaction.stageVerifiedArtifact({
      packageKey: "node_modules/alpha",
      name: "alpha",
      version: "1.0.0",
      sha256,
      bytes,
      hasInstallScript: false,
    });

    await expect(transaction.commit()).rejects.toMatchObject({ name: "AbortError" });
    expect(fixture.snapshots).toHaveBeenCalledOnce();
    await transaction.rollback();
    expect(fixture.stop).toHaveBeenCalled();
  });

  it("forwards cancellation to sandbox creation, setup, artifact staging, preflight, and snapshot", async () => {
    const controller = new AbortController();
    const fixture = setup();
    const { transaction } = await beginVercelNpmBundleTransaction(
      { ...transactionInput, signal: controller.signal },
      fixture,
    );
    await stageNpmCli(transaction, fixture);
    const bytes = Buffer.from("verified npm archive bytes");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    fixture.setReport(report({
      name: "alpha",
      version: "1.0.0",
      sha256,
      compressedBytes: bytes.byteLength,
    }));

    await transaction.stageVerifiedArtifact({
      packageKey: "node_modules/alpha",
      name: "alpha",
      version: "1.0.0",
      sha256,
      bytes,
      hasInstallScript: false,
    });
    await transaction.commit();

    expect(fixture.createSandbox).toHaveBeenCalledWith(controller.signal);
    for (const call of vi.mocked(fixture.sandbox.mkDir).mock.calls) {
      expect(call[1]?.signal).toBe(controller.signal);
    }
    for (const call of vi.mocked(fixture.sandbox.writeFiles).mock.calls) {
      expect(call[1]?.signal).toBe(controller.signal);
    }
    expect(fixture.commands[0].signal).toBe(controller.signal);
    expect(fixture.snapshots.mock.calls[0]?.[0]?.signal).toBe(controller.signal);
  });

  it("stops the disposable sandbox on rollback", async () => {
    const fixture = setup();
    const { transaction } = await beginVercelNpmBundleTransaction(transactionInput, fixture);
    await transaction.rollback();
    expect(fixture.stop).toHaveBeenCalledOnce();
    expect(fixture.snapshots).not.toHaveBeenCalled();
  });

  it("rejects a failed isolated archive preflight", async () => {
    const fixture = setup({ exitCode: 1 });
    const bytes = Buffer.from("invalid archive");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    fixture.setReport(report({
      name: "alpha",
      version: "1.0.0",
      sha256,
      compressedBytes: bytes.byteLength,
    }));
    const { transaction } = await beginVercelNpmBundleTransaction(transactionInput, fixture);
    await stageNpmCli(transaction, fixture);
    await expect(transaction.stageVerifiedArtifact({
      packageKey: "node_modules/alpha",
      name: "alpha",
      version: "1.0.0",
      sha256,
      bytes,
      hasInstallScript: false,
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
