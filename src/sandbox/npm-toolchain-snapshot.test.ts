import { describe, expect, it, vi } from "vitest";
import {
  prepareNpmToolchainSnapshot,
  type NpmToolchainDependencies,
  type NpmToolchainSandbox,
} from "./npm-toolchain-snapshot.js";

const sourceBundleId = "artifact-bundle-snapshot-001";
const repository = "example-owner/example-repo";
const commitSha = "a".repeat(40);
const planId = "b".repeat(64);
const packageManager = "npm@10.8.2";
const nodeEngine = ">=24.0.0";
const bundleManifest = {
  schemaVersion: 1,
  repository,
  commitSha,
  planId,
  packageManager,
  nodeEngine,
  artifactCount: 1,
  compressedBytes: 128,
  expandedBytes: 512,
  artifacts: [],
};
const toolchainLockfile = JSON.stringify({
  name: "engineering-director-npm-toolchain",
  lockfileVersion: 3,
  packages: {},
});

function setup(options: {
  nodeVersion?: string;
  npmVersion?: string;
  installExitCode?: number;
  snapshotId?: string;
  lockfile?: string;
  bundleManifestOverride?: Record<string, unknown>;
} = {}) {
  const writes: Array<{ path: string; content: Buffer }> = [];
  const commands: Array<{
    cmd: string;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
  }> = [];
  const stop = vi.fn(async () => undefined);
  const snapshot = vi.fn(async () => ({
    snapshotId: options.snapshotId ?? "npm-toolchain-snapshot-001",
  }));

  const sandbox: NpmToolchainSandbox = {
    writeFiles: vi.fn(async (files) => { writes.push(...files); }),
    readFileToBuffer: vi.fn(async ({ path }) => {
      if (path.endsWith("/bundle-manifest.json")) {
        return Buffer.from(JSON.stringify({ ...bundleManifest, ...options.bundleManifestOverride }));
      }
      if (path.endsWith("/package-lock.json")) {
        return Buffer.from(options.lockfile ?? toolchainLockfile);
      }
      return null;
    }),
    runCommand: vi.fn(async (command) => {
      commands.push(command);
      const output = (value: string) => {
        command.stdout?.write(value);
        command.stderr?.write("");
      };
      let exitCode = 0;
      if (command.cmd === "node" && command.args[0] === "--version") {
        output(options.nodeVersion ?? "v24.11.1\n");
      } else if (command.cmd === "npm" && command.args[0] === "install") {
        output("added npm toolchain packages\n");
        exitCode = options.installExitCode ?? 0;
      } else if (
        command.cmd === "node" &&
        command.args[0]?.endsWith("/npm/bin/npm-cli.js")
      ) {
        output(options.npmVersion ?? "10.8.2\n");
      } else {
        exitCode = 99;
      }
      return { exitCode };
    }),
    snapshot,
    stop,
  };

  const createSandbox = vi.fn(async () => sandbox);
  const dependencies: NpmToolchainDependencies = { createSandbox };
  return { sandbox, dependencies, createSandbox, writes, commands, stop, snapshot };
}

describe("prepareNpmToolchainSnapshot", () => {
  it("provisions the exact npm CLI in an isolated registry-only toolchain sandbox and snapshots it", async () => {
    const fixture = setup();
    const result = await prepareNpmToolchainSnapshot(
      { sourceBundleId, repository, commitSha, planId, packageManager, nodeEngine },
      fixture.dependencies,
    );

    expect(result).toMatchObject({
      status: "prepared",
      sourceBundleId,
      toolchainSnapshotId: "npm-toolchain-snapshot-001",
      npmVersion: "10.8.2",
      nodeVersion: "24.11.1",
    });
    expect(fixture.createSandbox).toHaveBeenCalledWith(sourceBundleId);
    expect(fixture.commands.map((command) => [command.cmd, command.args[0]])).toEqual([
      ["node", "--version"],
      ["npm", "install"],
      ["node", "/vercel/sandbox/.engineering-director-toolchain/node_modules/npm/bin/npm-cli.js"],
    ]);
    const install = fixture.commands.find((command) => command.args[0] === "install");
    expect(install?.args).toContain("--ignore-scripts");
    expect(install?.env).toMatchObject({
      NPM_CONFIG_USERCONFIG: "/dev/null",
      npm_config_registry: "https://registry.npmjs.org/",
      npm_config_ignore_scripts: "true",
      npm_config_engine_strict: "true",
    });
    expect(fixture.writes[0].path).toBe(".engineering-director-toolchain/package.json");
    const manifest = fixture.writes.find((file) =>
      file.path === "project/.engineering-director/npm-toolchain.json"
    );
    expect(manifest?.content.toString("utf8")).toContain('"npmVersion":"10.8.2"');
    expect(fixture.snapshot).toHaveBeenCalledOnce();
    expect(fixture.stop).not.toHaveBeenCalled();
  });

  it("blocks non-exact npm packageManager declarations before creating a sandbox", async () => {
    const fixture = setup();
    const result = await prepareNpmToolchainSnapshot(
      { sourceBundleId, repository, commitSha, planId, packageManager: "npm@^10.8.2", nodeEngine: ">=20" },
      fixture.dependencies,
    );
    expect(result.status).toBe("blocked");
    expect(fixture.createSandbox).not.toHaveBeenCalled();
  });

  it("blocks when the fixed Node 24 image does not satisfy the project's engine range", async () => {
    const fixture = setup({ nodeVersion: "v24.11.1\n" });
    const result = await prepareNpmToolchainSnapshot(
      { sourceBundleId, repository, commitSha, planId, packageManager, nodeEngine: ">=26" },
      fixture.dependencies,
    );
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("does not satisfy");
    expect(fixture.commands).toHaveLength(1);
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("blocks when the source bundle manifest belongs to another commit", async () => {
    const fixture = setup({
      bundleManifestOverride: { commitSha: "c".repeat(40) },
    });
    const result = await prepareNpmToolchainSnapshot(
      { sourceBundleId, repository, commitSha, planId, packageManager, nodeEngine },
      fixture.dependencies,
    );
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("does not match the immutable npm plan");
    expect(fixture.commands).toHaveLength(1);
    expect(fixture.snapshot).not.toHaveBeenCalled();
  });

  it("fails closed when the toolchain install command fails", async () => {
    const fixture = setup({ installExitCode: 1 });
    const result = await prepareNpmToolchainSnapshot(
      { sourceBundleId, repository, commitSha, planId, packageManager, nodeEngine },
      fixture.dependencies,
    );
    expect(result.status).toBe("failed");
    expect(result.reason).toContain("could not be provisioned");
    expect(fixture.snapshot).not.toHaveBeenCalled();
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("rejects an installed npm CLI version that differs from the exact pin", async () => {
    const fixture = setup({ npmVersion: "11.0.0\n" });
    const result = await prepareNpmToolchainSnapshot(
      { sourceBundleId, repository, commitSha, planId, packageManager, nodeEngine },
      fixture.dependencies,
    );
    expect(result.status).toBe("failed");
    expect(result.reason).toContain("does not match");
    expect(fixture.snapshot).not.toHaveBeenCalled();
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("rejects a missing, oversized, or unsupported toolchain lockfile", async () => {
    const malformed = setup({ lockfile: "not json" });
    const malformedResult = await prepareNpmToolchainSnapshot(
      { sourceBundleId, repository, commitSha, planId, packageManager, nodeEngine },
      malformed.dependencies,
    );
    expect(malformedResult.status).toBe("failed");
    expect(malformedResult.reason).toContain("not valid JSON");
    expect(malformed.stop).toHaveBeenCalledOnce();

    const unsupported = setup({
      lockfile: JSON.stringify({ lockfileVersion: 2, packages: {} }),
    });
    const unsupportedResult = await prepareNpmToolchainSnapshot(
      { sourceBundleId, repository, commitSha, planId, packageManager, nodeEngine },
      unsupported.dependencies,
    );
    expect(unsupportedResult.status).toBe("failed");
    expect(unsupportedResult.reason).toContain("v3 format");
  });

  it("does not snapshot an interrupted toolchain preparation", async () => {
    const controller = new AbortController();
    const fixture = setup();
    const originalRun = fixture.sandbox.runCommand.bind(fixture.sandbox);
    fixture.sandbox.runCommand = vi.fn(async (command) => {
      const result = await originalRun(command);
      if (command.cmd === "npm") controller.abort();
      return result;
    });

    const result = await prepareNpmToolchainSnapshot(
      { sourceBundleId, repository, commitSha, planId, packageManager, nodeEngine, signal: controller.signal },
      fixture.dependencies,
    );
    expect(result.status).toBe("failed");
    expect(result.reason).toContain("cancelled");
    expect(fixture.snapshot).not.toHaveBeenCalled();
    expect(fixture.stop).toHaveBeenCalled();
  });
});
