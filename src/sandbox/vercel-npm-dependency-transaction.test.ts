import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createVercelNpmDependencyBundleTransaction,
  NPM_ARTIFACT_PREFLIGHT_TIMEOUT_MS,
  NPM_ARTIFACT_SANDBOX_TIMEOUT_MS,
  type VercelNpmArtifactSandbox,
  type VercelNpmTransactionDependencies,
} from "./vercel-npm-dependency-transaction.js";
import type { NpmCliExtractionReport } from "./npm-cli-extract-runner.mjs";
import type { NpmTarballPreflightReport } from "./npm-tarball-preflight.js";

const bytes = Buffer.from("known verified artifact bytes");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const npmCliBytes = Buffer.from("verified npm CLI archive fixture");
const npmCliSha256 = createHash("sha256").update(npmCliBytes).digest("hex");
const npmCliNodeEngine = "^18.17.0 || >=20.5.0";
const npmCliReport: NpmCliExtractionReport = {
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
};

const report: NpmTarballPreflightReport = {
  packageName: "fixture",
  packageVersion: "1.0.0",
  sha256,
  compressedBytes: bytes.byteLength,
  expandedBytes: 512,
  expandedFileBytes: 128,
  entryCount: 2,
  fileCount: 1,
  directoryCount: 1,
  maxPathDepth: 2,
};

function fakeSandbox(overrides: {
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  cliExitCode?: number;
} = {}) {
  const written: Array<{ path: string; content: Buffer }> = [];
  const sandbox: VercelNpmArtifactSandbox = {
    writeFiles: vi.fn(async (files) => {
      written.push(...files);
    }),
    runCommand: vi.fn(async (options) => {
      const isCliExtraction = options.args[0]?.includes("npm-cli-extract-cli.mjs");
      if (isCliExtraction) options.stdout.write(JSON.stringify(npmCliReport));
      else if (overrides.stdout !== undefined) options.stdout.write(overrides.stdout);
      else options.stdout.write(JSON.stringify(report));
      if (overrides.stderr) options.stderr.write(overrides.stderr);
      return { exitCode: isCliExtraction ? overrides.cliExitCode ?? 0 : overrides.exitCode ?? 0 };
    }),
    delete: vi.fn(async () => undefined),
  };
  return { sandbox, written };
}

function dependencies(
  sandbox: VercelNpmArtifactSandbox,
  overrides: Partial<VercelNpmTransactionDependencies> = {},
): VercelNpmTransactionDependencies {
  return {
    createSandbox: vi.fn(async () => sandbox),
    loadRuntimeFiles: vi.fn(async () => [{
      path: "/vercel/sandbox/project/node_modules/tar/package.json",
      content: Buffer.from('{"name":"tar"}'),
    }]),
    ...overrides,
  };
}

async function stageNpmCli(
  transaction: Awaited<ReturnType<typeof createVercelNpmDependencyBundleTransaction>>,
) {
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

describe("VercelNpmDependencyBundleTransaction", () => {
  it("creates a disposable deny-all microVM and installs only the trusted preflight runtime", async () => {
    const { sandbox, written } = fakeSandbox();
    const createSandbox = vi.fn(async (options) => {
      expect(options).toMatchObject({
        persistent: false,
        networkPolicy: "deny-all",
        timeout: NPM_ARTIFACT_SANDBOX_TIMEOUT_MS,
        resources: { vcpus: 1 },
      });
      return sandbox;
    });
    const deps = dependencies(sandbox, { createSandbox });
    const transaction = await createVercelNpmDependencyBundleTransaction(
      { expectedPackageCount: 1 },
      deps,
    );

    expect(createSandbox).toHaveBeenCalledOnce();
    expect(written).toHaveLength(1);
    expect(written[0].path).toBe("/vercel/sandbox/project/node_modules/tar/package.json");
    await transaction.rollback();
    expect(sandbox.delete).toHaveBeenCalledOnce();
  });

  it("stages an artifact at its SHA-256-derived path and runs only the fixed preflight CLI", async () => {
    const { sandbox, written } = fakeSandbox();
    const transaction = await createVercelNpmDependencyBundleTransaction(
      { expectedPackageCount: 1 },
      dependencies(sandbox),
    );

    const actual = await transaction.stageVerifiedArtifact({
      packageKey: "node_modules/fixture",
      name: "fixture",
      version: "1.0.0",
      sha256,
      bytes,
    });

    expect(actual).toEqual(report);
    expect(written.at(-1)).toMatchObject({
      path: `/vercel/sandbox/project/.engineering-director/artifacts/${sha256}.tgz`,
      content: bytes,
    });
    expect(sandbox.runCommand).toHaveBeenCalledWith(expect.objectContaining({
      cmd: "node",
      args: [
        "/vercel/sandbox/project/.engineering-director/preflight/npm-tarball-preflight-cli.mjs",
        `/vercel/sandbox/project/.engineering-director/artifacts/${sha256}.tgz`,
      ],
      cwd: "/vercel/sandbox/project",
      timeoutMs: NPM_ARTIFACT_PREFLIGHT_TIMEOUT_MS,
    }));
    await transaction.rollback();
  });

  it("commits only the expected number of preflighted packages and reports exact byte totals", async () => {
    const { sandbox } = fakeSandbox();
    const transaction = await createVercelNpmDependencyBundleTransaction(
      { expectedPackageCount: 1 },
      dependencies(sandbox),
    );
    await stageNpmCli(transaction);
    await transaction.stageVerifiedArtifact({
      packageKey: "node_modules/fixture",
      name: "fixture",
      version: "1.0.0",
      sha256,
      bytes,
    });
    const receipt = await transaction.commit();
    expect(receipt).toMatchObject({
      bundleId: expect.any(String),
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
    await transaction.dispose();
    await transaction.dispose();
    expect(sandbox.delete).toHaveBeenCalledOnce();
  });

  it("rejects tampered bytes, duplicate package keys, and mismatched archive identity", async () => {
    const { sandbox } = fakeSandbox();
    const transaction = await createVercelNpmDependencyBundleTransaction(
      { expectedPackageCount: 2 },
      dependencies(sandbox),
    );
    await expect(transaction.stageVerifiedArtifact({
      packageKey: "node_modules/fixture",
      name: "fixture",
      version: "1.0.0",
      sha256: "b".repeat(64),
      bytes,
    })).rejects.toThrow("do not match their SHA-256");

    await transaction.stageVerifiedArtifact({
      packageKey: "node_modules/fixture",
      name: "fixture",
      version: "1.0.0",
      sha256,
      bytes,
    });
    await expect(transaction.stageVerifiedArtifact({
      packageKey: "node_modules/fixture",
      name: "fixture",
      version: "1.0.0",
      sha256,
      bytes,
    })).rejects.toThrow("invalid or duplicated");

    const { sandbox: mismatchSandbox } = fakeSandbox({
      stdout: JSON.stringify({ ...report, packageName: "other" }),
    });
    const mismatch = await createVercelNpmDependencyBundleTransaction(
      { expectedPackageCount: 1 },
      dependencies(mismatchSandbox),
    );
    await expect(mismatch.stageVerifiedArtifact({
      packageKey: "node_modules/fixture",
      name: "fixture",
      version: "1.0.0",
      sha256,
      bytes,
    })).rejects.toThrow("does not match the immutable lockfile entry");
    await mismatch.rollback();
    await transaction.rollback();
  });

  it("rejects failed commands and invalid preflight output", async () => {
    const { sandbox } = fakeSandbox({ exitCode: 1 });
    const transaction = await createVercelNpmDependencyBundleTransaction(
      { expectedPackageCount: 1 },
      dependencies(sandbox),
    );
    await expect(transaction.stageVerifiedArtifact({
      packageKey: "node_modules/fixture",
      name: "fixture",
      version: "1.0.0",
      sha256,
      bytes,
    })).rejects.toThrow("preflight failed");
    await transaction.rollback();

    const { sandbox: invalidSandbox } = fakeSandbox({ stdout: "not-json" });
    const invalid = await createVercelNpmDependencyBundleTransaction(
      { expectedPackageCount: 1 },
      dependencies(invalidSandbox),
    );
    await expect(invalid.stageVerifiedArtifact({
      packageKey: "node_modules/fixture",
      name: "fixture",
      version: "1.0.0",
      sha256,
      bytes,
    })).rejects.toThrow("invalid JSON");
    await invalid.rollback();
  });

  it("rolls back initialization failures and rejects incomplete commits", async () => {
    const { sandbox } = fakeSandbox();
    await expect(createVercelNpmDependencyBundleTransaction(
      { expectedPackageCount: 1 },
      dependencies(sandbox, {
        loadRuntimeFiles: async () => { throw new Error("runtime packaging failed"); },
      }),
    )).rejects.toThrow("runtime packaging failed");
    expect(sandbox.delete).toHaveBeenCalledOnce();

    const { sandbox: incompleteSandbox } = fakeSandbox();
    const incomplete = await createVercelNpmDependencyBundleTransaction(
      { expectedPackageCount: 2 },
      dependencies(incompleteSandbox),
    );
    await stageNpmCli(incomplete);
    await incomplete.stageVerifiedArtifact({
      packageKey: "node_modules/fixture",
      name: "fixture",
      version: "1.0.0",
      sha256,
      bytes,
    });
    await expect(incomplete.commit()).rejects.toThrow("missing packages or the pinned npm CLI toolchain");
    await incomplete.rollback();
  });
});
