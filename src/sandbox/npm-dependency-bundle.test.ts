import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  acquireNpmDependencyBundle,
  type NpmDependencyBundleTransaction,
  type NpmDependencyBundleDependencies,
} from "./npm-dependency-bundle.js";
import { createNpmInstallPlanFromSources, type NpmInstallPlanSource } from "./npm-install-plan-service.js";
import type { NpmTarballPreflightReport } from "./npm-tarball-preflight.js";

const repository = "example-owner/example-repo";
const commitSha = "a".repeat(40);
const alphaBytes = Buffer.from("alpha tarball fixture");
const betaBytes = Buffer.from("beta tarball fixture");
const alphaIntegrity = "sha512-" + createHash("sha512").update(alphaBytes).digest("base64");
const betaIntegrity = "sha512-" + createHash("sha512").update(betaBytes).digest("base64");
const npmCliBytes = Buffer.from("verified npm CLI archive fixture");
const npmCliSha256 = createHash("sha256").update(npmCliBytes).digest("hex");
const npmCliArtifact = {
  name: "npm" as const,
  version: "10.8.2",
  nodeEngine: "^18.17.0 || >=20.5.0",
  tarballUrl: "https://registry.npmjs.org/npm/-/npm-10.8.2.tgz",
  integrity: "sha512-" + createHash("sha512").update(npmCliBytes).digest("base64"),
  integrityAlgorithm: "sha512" as const,
  byteLength: npmCliBytes.byteLength,
  sha256: npmCliSha256,
  bytes: npmCliBytes,
};

const packageJson = JSON.stringify({
  name: "fixture-project",
  version: "1.0.0",
  packageManager: "npm@10.8.2",
  dependencies: { alpha: "^1.0.0", beta: "^2.0.0" },
});
const packageLock = JSON.stringify({
  name: "fixture-project",
  version: "1.0.0",
  lockfileVersion: 3,
  packages: {
    "": {
      name: "fixture-project",
      version: "1.0.0",
      dependencies: { alpha: "^1.0.0", beta: "^2.0.0" },
    },
    "node_modules/alpha": {
      name: "alpha",
      version: "1.0.0",
      resolved: "https://registry.npmjs.org/alpha/-/alpha-1.0.0.tgz",
      integrity: alphaIntegrity,
    },
    "node_modules/beta": {
      name: "beta",
      version: "2.0.0",
      resolved: "https://registry.npmjs.org/beta/-/beta-2.0.0.tgz",
      integrity: betaIntegrity,
    },
  },
});

function source(path: string, content: string, overrides: Partial<NpmInstallPlanSource> = {}): NpmInstallPlanSource {
  return {
    repository,
    path,
    ref: commitSha,
    sizeBytes: Buffer.byteLength(content, "utf8"),
    content,
    ...overrides,
  };
}

const sources = {
  manifest: source("package.json", packageJson),
  lockfile: source("package-lock.json", packageLock),
};

const plan = createNpmInstallPlanFromSources(
  { repository, commitSha },
  sources,
);
if (plan.status !== "ready" || typeof plan.planId !== "string") {
  throw new Error("Bundle test fixture must produce a ready immutable npm plan.");
}
const planId = plan.planId;

function preflight(
  input: { name: string; version: string; sha256: string; bytes: Uint8Array },
  overrides: Partial<NpmTarballPreflightReport> = {},
): NpmTarballPreflightReport {
  return {
    packageName: input.name,
    packageVersion: input.version,
    sha256: input.sha256,
    compressedBytes: input.bytes.byteLength,
    expandedBytes: 512,
    expandedFileBytes: 128,
    entryCount: 2,
    fileCount: 1,
    directoryCount: 1,
    maxPathDepth: 2,
    ...overrides,
  };
}

function makeTransaction(options: {
  preflightOverride?: (input: { name: string; version: string; sha256: string; bytes: Uint8Array }) => Partial<NpmTarballPreflightReport>;
  failStageAt?: number;
} = {}) {
  const staged: Array<{ packageKey: string; name: string; version: string; sha256: string; bytes: Uint8Array }> = [];
  let stagedNpmCli: typeof npmCliArtifact | undefined;
  const transaction: NpmDependencyBundleTransaction = {
    stageVerifiedNpmCliArtifact: vi.fn(async (input) => {
      stagedNpmCli = {
        ...npmCliArtifact,
        version: input.version,
        nodeEngine: input.nodeEngine,
        sha256: input.sha256,
        byteLength: input.byteLength,
        bytes: input.bytes,
      };
      return {
        name: "npm" as const,
        version: input.version,
        nodeEngine: input.nodeEngine,
        cliPath: "/tmp/engineering-director-npm-cli/bin/npm-cli.js",
        archiveSha256: input.sha256,
        compressedBytes: input.byteLength,
        expandedBytes: 1_024,
        expandedFileBytes: 512,
        entryCount: 20,
        fileCount: 15,
        directoryCount: 5,
      };
    }),
    stageVerifiedArtifact: vi.fn(async (input) => {
      if (options.failStageAt === staged.length + 1) throw new Error("sandbox transfer failed");
      staged.push(input);
      return preflight(input, options.preflightOverride?.(input));
    }),
    commit: vi.fn(async () => ({
      bundleId: "bundle-fixture-001",
      artifactCount: staged.length,
      compressedBytes: staged.reduce((total, item) => total + item.bytes.byteLength, npmCliBytes.byteLength),
      expandedBytes: staged.length * 512 + 1_024,
      npmCli: {
        version: stagedNpmCli!.version,
        nodeEngine: stagedNpmCli!.nodeEngine,
        sha256: stagedNpmCli!.sha256,
        compressedBytes: stagedNpmCli!.byteLength,
        expandedBytes: 1_024,
      },
    })),
    rollback: vi.fn(async () => undefined),
  };
  return { transaction, staged };
}

function dependencies(
  transaction: NpmDependencyBundleTransaction,
  overrides: Partial<NpmDependencyBundleDependencies> = {},
): NpmDependencyBundleDependencies {
  return {
    readFile: async (_repository, path) =>
      path === "package.json" ? sources.manifest : sources.lockfile,
    acquireNpmCli: vi.fn(async (version) => ({
      ...npmCliArtifact,
      version,
    })),
    download: vi.fn(async (url) => {
      if (url.includes("/alpha/")) {
        return { bytes: alphaBytes, byteLength: alphaBytes.byteLength, integrityAlgorithm: "sha512" as const };
      }
      return { bytes: betaBytes, byteLength: betaBytes.byteLength, integrityAlgorithm: "sha512" as const };
    }),
    beginTransaction: vi.fn(async () => transaction),
    ...overrides,
  };
}

describe("acquireNpmDependencyBundle", () => {
  it("acquires every package sequentially and commits one verified bundle", async () => {
    const { transaction, staged } = makeTransaction();
    const downloadOrder: string[] = [];
    let activeDownloads = 0;
    let maxConcurrentDownloads = 0;
    const deps = dependencies(transaction, {
      download: async (url) => {
        activeDownloads += 1;
        maxConcurrentDownloads = Math.max(maxConcurrentDownloads, activeDownloads);
        downloadOrder.push(url);
        const bytes = url.includes("/alpha/") ? alphaBytes : betaBytes;
        await Promise.resolve();
        activeDownloads -= 1;
        return {
          bytes,
          byteLength: bytes.byteLength,
          integrityAlgorithm: "sha512",
        };
      },
    });

    const result = await acquireNpmDependencyBundle(
      { repository, commitSha, planId },
      deps,
    );

    expect(result).toMatchObject({
      status: "acquired",
      repository,
      commitSha,
      planId,
      bundleId: "bundle-fixture-001",
      packageCount: 2,
      compressedBytes: npmCliBytes.byteLength + alphaBytes.byteLength + betaBytes.byteLength,
      expandedBytes: 2_048,
      npmCli: {
        version: "10.8.2",
        nodeEngine: npmCliArtifact.nodeEngine,
        sha256: npmCliSha256,
        compressedBytes: npmCliBytes.byteLength,
        expandedBytes: 1_024,
      },
      artifacts: [
        { packageKey: "node_modules/alpha", name: "alpha", version: "1.0.0" },
        { packageKey: "node_modules/beta", name: "beta", version: "2.0.0" },
      ],
    });
    expect(staged).toHaveLength(2);
    expect(transaction.stageVerifiedNpmCliArtifact).toHaveBeenCalledOnce();
    expect(deps.acquireNpmCli).toHaveBeenCalledWith("10.8.2", { signal: undefined });
    expect(downloadOrder).toHaveLength(2);
    expect(maxConcurrentDownloads).toBe(1);
    expect(transaction.commit).toHaveBeenCalledOnce();
    expect(transaction.rollback).not.toHaveBeenCalled();
  });

  it("blocks a mismatched plan identifier before opening a transaction", async () => {
    const { transaction } = makeTransaction();
    const deps = dependencies(transaction);
    const result = await acquireNpmDependencyBundle(
      { repository, commitSha, planId: "b".repeat(64) },
      deps,
    );
    if (result.status !== "blocked") throw new Error("Expected plan mismatch to block acquisition.");
    expect(result.reason).toContain("does not match");
    expect(deps.beginTransaction).not.toHaveBeenCalled();
    expect(deps.download).not.toHaveBeenCalled();
  });

  it("blocks npm v2 before downloading because offline installation is v3-only", async () => {
    const v2Lock = JSON.stringify({
      name: "fixture-project",
      version: "1.0.0",
      lockfileVersion: 2,
      packages: JSON.parse(packageLock).packages,
    });
    const v2Sources = {
      manifest: sources.manifest,
      lockfile: source("package-lock.json", v2Lock),
    };
    const v2Plan = createNpmInstallPlanFromSources({ repository, commitSha }, v2Sources);
    if (v2Plan.status !== "ready" || typeof v2Plan.planId !== "string") throw new Error("Expected v2 planning fixture.");
    const v2PlanId = v2Plan.planId;
    const { transaction } = makeTransaction();
    const deps = dependencies(transaction, {
      readFile: async (_repository, path) => path === "package.json" ? v2Sources.manifest : v2Sources.lockfile,
    });
    const result = await acquireNpmDependencyBundle(
      { repository, commitSha, planId: v2PlanId },
      deps,
    );
    if (result.status !== "blocked") throw new Error("Expected npm v2 to be blocked.");
    expect(result.reason).toContain("lockfile v3 only");
    expect(deps.download).not.toHaveBeenCalled();
    expect(deps.beginTransaction).not.toHaveBeenCalled();
  });

  it("returns no-dependencies without opening a transaction", async () => {
    const emptyManifest = JSON.stringify({
      name: "fixture-project",
      version: "1.0.0",
      packageManager: "npm@10.8.2",
      dependencies: {},
    });
    const emptyLock = JSON.stringify({
      name: "fixture-project",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: { "": { name: "fixture-project", version: "1.0.0" } },
    });
    const emptySources = {
      manifest: source("package.json", emptyManifest),
      lockfile: source("package-lock.json", emptyLock),
    };
    const emptyPlan = createNpmInstallPlanFromSources({ repository, commitSha }, emptySources);
    if (emptyPlan.status !== "no-dependencies") throw new Error("Expected empty dependency plan.");
    const { transaction } = makeTransaction();
    const deps = dependencies(transaction, {
      readFile: async (_repository, path) => path === "package.json" ? emptySources.manifest : emptySources.lockfile,
    });
    const result = await acquireNpmDependencyBundle(
      { repository, commitSha, planId: "b".repeat(64) },
      deps,
    );
    expect(result.status).toBe("no-dependencies");
    expect(deps.beginTransaction).not.toHaveBeenCalled();
  });

  it("rolls back if a later artifact download fails", async () => {
    const { transaction, staged } = makeTransaction();
    const deps = dependencies(transaction, {
      download: vi.fn(async (url) => {
        if (url.includes("/beta/")) throw new Error("registry unavailable");
        return { bytes: alphaBytes, byteLength: alphaBytes.byteLength, integrityAlgorithm: "sha512" as const };
      }),
    });
    await expect(acquireNpmDependencyBundle(
      { repository, commitSha, planId },
      deps,
    )).rejects.toThrow("registry unavailable");
    expect(staged).toHaveLength(1);
    expect(transaction.commit).not.toHaveBeenCalled();
    expect(transaction.rollback).toHaveBeenCalledOnce();
  });

  it("rolls back if isolated preflight reports the wrong package identity", async () => {
    const { transaction, staged } = makeTransaction({
      preflightOverride: () => ({ packageName: "attacker-package" }),
    });
    await expect(acquireNpmDependencyBundle(
      { repository, commitSha, planId },
      dependencies(transaction),
    )).rejects.toThrow("invalid or mismatched artifact metadata");
    expect(staged).toHaveLength(1);
    expect(transaction.rollback).toHaveBeenCalledOnce();
  });

  it("enforces aggregate compressed and expanded byte budgets transactionally", async () => {
    const compressed = makeTransaction();
    await expect(acquireNpmDependencyBundle(
      { repository, commitSha, planId },
      dependencies(compressed.transaction),
      { maxCompressedBytes: alphaBytes.byteLength },
    )).rejects.toThrow("aggregate compressed-byte budget");
    expect(compressed.transaction.rollback).toHaveBeenCalledOnce();

    const expanded = makeTransaction();
    await expect(acquireNpmDependencyBundle(
      { repository, commitSha, planId },
      dependencies(expanded.transaction),
      { maxExpandedBytes: 700 },
    )).rejects.toThrow("aggregate expanded-byte budget");
    expect(expanded.transaction.rollback).toHaveBeenCalledOnce();
  });

  it("rejects tampered artifact bytes before staging", async () => {
    const { transaction, staged } = makeTransaction();
    const deps = dependencies(transaction, {
      download: async () => ({
        bytes: Buffer.from("tampered bytes"),
        byteLength: Buffer.byteLength("tampered bytes"),
        integrityAlgorithm: "sha512",
      }),
    });
    await expect(acquireNpmDependencyBundle(
      { repository, commitSha, planId },
      deps,
    )).rejects.toThrow("independent integrity verification");
    expect(staged).toHaveLength(0);
    expect(transaction.rollback).toHaveBeenCalledOnce();
  });

  it("rolls back when cancellation arrives after the last artifact but before commit", async () => {
    const { transaction } = makeTransaction();
    const controller = new AbortController();
    const stage = transaction.stageVerifiedArtifact.bind(transaction);
    transaction.stageVerifiedArtifact = vi.fn(async (input) => {
      const report = await stage(input);
      if (input.name === "beta") controller.abort();
      return report;
    });
    await expect(acquireNpmDependencyBundle(
      { repository, commitSha, planId },
      dependencies(transaction),
      { signal: controller.signal },
    )).rejects.toThrow("cancelled before commit");
    expect(transaction.commit).not.toHaveBeenCalled();
    expect(transaction.rollback).toHaveBeenCalledOnce();
  });

  it("does not attempt rollback after the sink has committed", async () => {
    const { transaction } = makeTransaction();
    vi.spyOn(transaction, "commit").mockResolvedValue({
      bundleId: "",
      artifactCount: 2,
      compressedBytes: alphaBytes.byteLength + betaBytes.byteLength + npmCliBytes.byteLength,
      expandedBytes: 2_048,
      npmCli: {
        version: "10.8.2",
        nodeEngine: npmCliArtifact.nodeEngine,
        sha256: npmCliSha256,
        compressedBytes: npmCliBytes.byteLength,
        expandedBytes: 1_024,
      },
    });
    await expect(acquireNpmDependencyBundle(
      { repository, commitSha, planId },
      dependencies(transaction),
    )).rejects.toThrow("committed artifact transaction returned an inconsistent receipt");
    expect(transaction.commit).toHaveBeenCalledOnce();
    expect(transaction.rollback).not.toHaveBeenCalled();
  });

  it("blocks a changed immutable source snapshot before starting acquisition", async () => {
    const { transaction } = makeTransaction();
    const deps = dependencies(transaction, {
      readFile: async (_repository, path) =>
        path === "package.json"
          ? source(path, packageJson)
          : source(path, packageLock, { content: packageLock + " " }),
    });
    const result = await acquireNpmDependencyBundle(
      { repository, commitSha, planId },
      deps,
    );
    if (result.status !== "blocked") throw new Error("Expected source mismatch to block acquisition.");
    expect(result.reason).toContain("file-size verification");
    expect(deps.beginTransaction).not.toHaveBeenCalled();
  });
});
