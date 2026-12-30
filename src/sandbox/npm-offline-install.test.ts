import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createNpmInstallPlanFromSources } from "./npm-install-plan-service.js";
import {
  installNpmDependenciesInIsolatedSandbox,
  type OfflineInstallDependencies,
  type OfflineInstallSandbox,
  type OfflineInstallSandboxCommandResult,
} from "./npm-offline-install.js";

const repository = "example-owner/example-repo";
const commitSha = "a".repeat(40);
const packageBytes = Buffer.from("fixture package tarball bytes");
const sha512 = createHash("sha512").update(packageBytes).digest("base64");
const sha256 = createHash("sha256").update(packageBytes).digest("hex");
const npmCliBytes = Buffer.from("verified npm CLI archive bytes");
const npmCliSha256 = createHash("sha256").update(npmCliBytes).digest("hex");
const npmCliNodeEngine = "^18.17.0 || >=20.5.0";
const npmCliPath = "/tmp/engineering-director-npm-cli/bin/npm-cli.js";

const packageJson = JSON.stringify({
  name: "fixture-project",
  version: "1.0.0",
  packageManager: "npm@10.8.2",
  engines: { node: ">=24.0.0" },
  scripts: { preinstall: "echo SHOULD_NOT_RUN" },
  dependencies: { alpha: "^1.0.0" },
});
const packageLock = JSON.stringify({
  name: "fixture-project",
  version: "1.0.0",
  lockfileVersion: 3,
  packages: {
    "": {
      name: "fixture-project",
      version: "1.0.0",
      dependencies: { alpha: "^1.0.0" },
    },
    "node_modules/alpha": {
      name: "alpha",
      version: "1.0.0",
      resolved: "https://registry.npmjs.org/alpha/-/alpha-1.0.0.tgz",
      integrity: `sha512-${sha512}`,
      hasInstallScript: true,
    },
  },
});

const source = {
  manifest: {
    repository,
    path: "package.json",
    ref: commitSha,
    sizeBytes: Buffer.byteLength(packageJson, "utf8"),
    content: packageJson,
  },
  lockfile: {
    repository,
    path: "package-lock.json",
    ref: commitSha,
    sizeBytes: Buffer.byteLength(packageLock, "utf8"),
    content: packageLock,
  },
};
const plan = createNpmInstallPlanFromSources({ repository, commitSha }, source);
if (plan.status !== "ready" || typeof plan.planId !== "string") {
  throw new Error("The offline install test fixture must produce a ready plan.");
}
const planId = plan.planId;

const bundleManifest = {
  schemaVersion: 2,
  repository,
  commitSha,
  planId,
  packageJsonSha256: plan.packageJsonSha256,
  packageLockSha256: plan.packageLockSha256,
  packageManager: plan.packageManager,
  nodeEngine: plan.nodeEngine,
  npmCli: {
    version: "10.8.2",
    nodeEngine: npmCliNodeEngine,
    sha256: npmCliSha256,
    compressedBytes: npmCliBytes.byteLength,
    expandedBytes: 1_024,
  },
  artifactCount: 1,
  compressedBytes: packageBytes.byteLength + npmCliBytes.byteLength,
  expandedBytes: 1_536,
  artifacts: [{
    packageKey: "node_modules/alpha",
    name: "alpha",
    version: "1.0.0",
    sha256,
    compressedBytes: packageBytes.byteLength,
    expandedBytes: 512,
    hasInstallScript: true,
  }],
};

const files = [
  { path: "package.json", content: packageJson },
  { path: "package-lock.json", content: packageLock },
  { path: "test/alpha.test.js", content: "import { test } from 'node:test';\ntest('fixture', () => {});\n" },
];

function setup(options: {
  npmVersion?: string;
  nodeVersion?: string;
  installExitCode?: number;
  testExitCode?: number;
  installOutput?: string;
  bundleOverride?: Record<string, unknown>;
  artifactDigest?: string;
  npmCliDigest?: string;
  npmCliExtractionExitCode?: number;
  npmCliVersion?: string;
  abortOnTest?: AbortController;
} = {}) {
  const writes: Array<{ path: string; content: Buffer }> = [];
  const fileOperationSignals: Array<AbortSignal | undefined> = [];
  const commands: Array<{
    cmd: string;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
    timeoutMs: number;
    signal?: AbortSignal;
  }> = [];
  const stop = vi.fn(async () => undefined);

  const sandbox: OfflineInstallSandbox = {
    readFileToBuffer: vi.fn(async ({ path }, operationOptions) => {
      fileOperationSignals.push(operationOptions?.signal);
      return path.endsWith("bundle-manifest.json")
        ? Buffer.from(JSON.stringify({ ...bundleManifest, ...options.bundleOverride }))
        : null;
    }),
    writeFiles: vi.fn(async (items, operationOptions) => {
      fileOperationSignals.push(operationOptions?.signal);
      writes.push(...items);
    }),
    runCommand: vi.fn(async (command) => {
      commands.push(command);
      if (command.args[0] === "--test") options.abortOnTest?.abort();
      const output = (value: string) => {
        command.stdout?.write(value);
        command.stderr?.write("");
      };
      let exitCode = 0;
      if (command.cmd === "sha256sum") {
        const isNpmCli = command.args[0]?.includes(npmCliSha256);
        output(`${isNpmCli ? options.npmCliDigest ?? npmCliSha256 : options.artifactDigest ?? sha256}  ${command.args[0]}\n`);
      } else if (command.cmd === "node" && command.args[0]?.endsWith("npm-cli-extract-cli.mjs")) {
        output(JSON.stringify({
          name: "npm",
          version: "10.8.2",
          nodeEngine: npmCliNodeEngine,
          cliPath: npmCliPath,
          archiveSha256: npmCliSha256,
          compressedBytes: npmCliBytes.byteLength,
          expandedBytes: 1_024,
          expandedFileBytes: 512,
          entryCount: 20,
          fileCount: 15,
          directoryCount: 5,
        }));
        exitCode = options.npmCliExtractionExitCode ?? 0;
      } else if (command.cmd === "node" && command.args[0] === "--version") {
        output(options.nodeVersion ?? "v24.11.1\n");
      } else if (command.cmd === "node" && command.args[0] === npmCliPath && command.args[1] === "--version") {
        output(options.npmVersion ?? "10.8.2\n");
      } else if (command.cmd === "node" && command.args[0] === npmCliPath && command.args[1] === "ci") {
        output(options.installOutput ?? "added 1 package\n");
        exitCode = options.installExitCode ?? 0;
      } else if (command.cmd === "node" && command.args[0] === "--test") {
        output("tests passed\n");
        exitCode = options.testExitCode ?? 0;
      } else {
        exitCode = 99;
      }
      const result: OfflineInstallSandboxCommandResult = { exitCode };
      return result;
    }),
    stop,
  };

  const createSandbox = vi.fn(async () => sandbox);
  const dependencies: OfflineInstallDependencies = { createSandbox };
  return { sandbox, dependencies, createSandbox, writes, commands, fileOperationSignals, stop };
}

function input(overrides: Partial<Parameters<typeof installNpmDependenciesInIsolatedSandbox>[0]> = {}) {
  return {
    repository,
    commitSha,
    planId,
    bundleId: "snapshot-bundle-001",
    files,
    ...overrides,
  };
}

describe("installNpmDependenciesInIsolatedSandbox", () => {
  it("installs only from the approved offline bundle, disables scripts, then runs fixed Node tests", async () => {
    const fixture = setup();
    const result = await installNpmDependenciesInIsolatedSandbox(
      input(),
      fixture.dependencies,
    );

    expect(result).toMatchObject({
      status: "passed",
      repository,
      commitSha,
      planId,
      bundleId: "snapshot-bundle-001",
      packageCount: 1,
      installScriptPackageCount: 1,
      rootLifecycleScriptsSkipped: ["preinstall"],
      nodeVersion: "24.11.1",
      npmVersion: "10.8.2",
      installExitCode: 0,
      testExitCode: 0,
    });
    expect(fixture.createSandbox).toHaveBeenCalledWith("snapshot-bundle-001", undefined);
    expect(fixture.commands.map((command) => [command.cmd, command.args])).toEqual([
      ["sha256sum", [`/vercel/sandbox/project/.engineering-director/artifacts/${sha256}.tgz`]],
      ["sha256sum", [`/vercel/sandbox/project/.engineering-director/artifacts/${npmCliSha256}.tgz`]],
      ["node", [
        "/vercel/sandbox/project/.engineering-director/preflight/npm-cli-extract-cli.mjs",
        npmCliSha256,
        "10.8.2",
        npmCliNodeEngine,
      ]],
      ["node", ["--version"]],
      ["node", [npmCliPath, "--version"]],
      ["node", [npmCliPath, "ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--no-progress"]],
      ["node", ["--test", "--test-reporter=dot"]],
    ]);
    expect(fixture.commands.map((command) => command.timeoutMs)).toEqual([
      5_000,
      5_000,
      30_000,
      5_000,
      5_000,
      3 * 60 * 1000,
      30_000,
    ]);
    const installCommand = fixture.commands.find((command) => command.args[1] === "ci");
    expect(installCommand?.env).toMatchObject({
      NPM_CONFIG_USERCONFIG: "/dev/null",
      npm_config_offline: "true",
      npm_config_ignore_scripts: "true",
      npm_config_audit: "false",
    });
    const offlineLock = fixture.writes.find((file) => file.path === "project/package-lock.json");
    expect(offlineLock?.content.toString("utf8")).toContain(
      `file:.engineering-director/artifacts/${sha256}.tgz`,
    );
    expect(offlineLock?.content.toString("utf8")).not.toContain("https://registry.npmjs.org");
    expect(result.warnings).toContain(
      "Package lifecycle scripts were disabled; packages that require generated native artifacts may not function.",
    );
    expect(result.warnings).toContain("Root package lifecycle scripts were skipped.");
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("forwards the abort signal to sandbox creation and every bounded command", async () => {
    const controller = new AbortController();
    const fixture = setup();
    const result = await installNpmDependenciesInIsolatedSandbox(
      input({ signal: controller.signal }),
      fixture.dependencies,
    );

    expect(result.status).toBe("passed");
    expect(fixture.createSandbox).toHaveBeenCalledWith("snapshot-bundle-001", controller.signal);
    expect(fixture.commands.length).toBeGreaterThan(0);
    expect(fixture.commands.every((command) => command.signal === controller.signal)).toBe(true);
    expect(fixture.fileOperationSignals.length).toBe(2);
    expect(fixture.fileOperationSignals.every((signal) => signal === controller.signal)).toBe(true);
  });

  it("reports cancellation during test execution and stops the sandbox only once", async () => {
    const controller = new AbortController();
    const fixture = setup({ abortOnTest: controller });
    const result = await installNpmDependenciesInIsolatedSandbox(
      input({ signal: controller.signal }),
      fixture.dependencies,
    );

    expect(result.status).toBe("failed");
    expect(result.reason).toContain("cancelled");
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("blocks when the staged manifest or lockfile differs from the approved plan", async () => {
    const fixture = setup();
    const changedFiles = files.map((file) =>
      file.path === "package.json"
        ? { ...file, content: packageJson.replace("fixture-project", "tampered-project") }
        : file
    );
    const result = await installNpmDependenciesInIsolatedSandbox(
      input({ files: changedFiles }),
      fixture.dependencies,
    );
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("do not exactly match");
    expect(fixture.createSandbox).not.toHaveBeenCalled();
  });

  it("blocks a bundle whose source plan identifier differs", async () => {
    const fixture = setup({
      bundleOverride: { planId: "b".repeat(64) },
    });
    const result = await installNpmDependenciesInIsolatedSandbox(input(), fixture.dependencies);
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("stored dependency bundle");
    expect(fixture.commands).toHaveLength(0);
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("blocks when a snapshot artifact does not match its content-addressed digest", async () => {
    const fixture = setup({ artifactDigest: "f".repeat(64) });
    const result = await installNpmDependenciesInIsolatedSandbox(input(), fixture.dependencies);
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("stored dependency bundle");
    expect(fixture.commands.some((command) => command.args[1] === "ci")).toBe(false);
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("blocks when the npm CLI archive digest differs from the approved bundle", async () => {
    const fixture = setup({ npmCliDigest: "f".repeat(64) });
    const result = await installNpmDependenciesInIsolatedSandbox(input(), fixture.dependencies);
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("pinned npm CLI archive");
    expect(fixture.commands.some((command) => command.args[1] === "ci")).toBe(false);
  });

  it("blocks when the isolated npm CLI extraction rejects the archive", async () => {
    const fixture = setup({ npmCliExtractionExitCode: 1 });
    const result = await installNpmDependenciesInIsolatedSandbox(input(), fixture.dependencies);
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("failed isolated extraction");
    expect(fixture.commands.some((command) => command.args[1] === "ci")).toBe(false);
  });

  it("blocks a bundle whose npm CLI version does not match the immutable packageManager pin", async () => {
    const fixture = setup({
      bundleOverride: {
        npmCli: { ...bundleManifest.npmCli, version: "10.8.3" },
      },
    });
    const result = await installNpmDependenciesInIsolatedSandbox(input(), fixture.dependencies);
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("stored dependency bundle");
    expect(fixture.commands).toHaveLength(0);
  });

  it("blocks when the sandbox npm version differs from the exact packageManager pin", async () => {
    const fixture = setup({ npmVersion: "11.0.0\n" });
    const result = await installNpmDependenciesInIsolatedSandbox(input(), fixture.dependencies);
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("does not match");
    expect(fixture.commands.some((command) => command.args[1] === "ci")).toBe(false);
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("blocks when the sandbox Node.js version does not satisfy the approved engine range", async () => {
    const fixture = setup({ nodeVersion: "v22.0.0\n" });
    const result = await installNpmDependenciesInIsolatedSandbox(input(), fixture.dependencies);
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("does not satisfy");
    expect(fixture.commands.some((command) => command.args[1] === "ci")).toBe(false);
  });

  it("does not run tests when offline installation fails", async () => {
    const fixture = setup({ installExitCode: 1 });
    const result = await installNpmDependenciesInIsolatedSandbox(input(), fixture.dependencies);
    expect(result.status).toBe("failed");
    expect(result.installExitCode).toBe(1);
    expect(result.testExitCode).toBeNull();
    expect(fixture.commands.some((command) => command.args[0] === "--test")).toBe(false);
  });

  it("blocks secret-bearing files and pre-existing node_modules before sandbox creation", async () => {
    const secret = setup();
    const secretResult = await installNpmDependenciesInIsolatedSandbox(
      input({ files: [...files, { path: ".env", content: "API_KEY=not-a-real-key" }] }),
      secret.dependencies,
    );
    expect(secretResult.status).toBe("blocked");
    expect(secret.createSandbox).not.toHaveBeenCalled();

    const nodeModules = setup();
    const modulesResult = await installNpmDependenciesInIsolatedSandbox(
      input({ files: [...files, { path: "node_modules/alpha/index.js", content: "export {}" }] }),
      nodeModules.dependencies,
    );
    expect(modulesResult.status).toBe("blocked");
    expect(nodeModules.createSandbox).not.toHaveBeenCalled();
  });

  it("requires a supported test file before provisioning a sandbox", async () => {
    const fixture = setup();
    const result = await installNpmDependenciesInIsolatedSandbox(
      input({ files: files.filter((file) => file.path !== "test/alpha.test.js") }),
      fixture.dependencies,
    );
    expect(result.status).toBe("blocked");
    expect(fixture.createSandbox).not.toHaveBeenCalled();
  });

  it("caps install and test output while continuing to drain streams", async () => {
    const fixture = setup({ installOutput: "x".repeat(20_000) });
    const result = await installNpmDependenciesInIsolatedSandbox(input(), fixture.dependencies);
    expect(result.status).toBe("passed");
    expect(result.installStdout).toHaveLength(16_000);
    expect(result.installOutputTruncated).toBe(true);
  });
});
