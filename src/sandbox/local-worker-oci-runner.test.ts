import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createWorkspaceSnapshotArchive } from "./workspace-snapshot-archive.js";
import {
  buildLocalWorkerOciArguments,
  LOCAL_WORKER_NODE_TEST_IMAGE,
  LOCAL_WORKER_NODE_TEST_RUNTIME_ID,
  runLocalWorkerNodeTests,
} from "./local-worker-oci-runner.js";
import type { LocalWorkerOciRunnerDependencies } from "./local-worker-oci-runner.js";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

function archive() {
  return createWorkspaceSnapshotArchive({
    repository: "owner/repository",
    workspaceRevision: 4,
    sourceCommit: null,
    files: [{
      path: "test/smoke.test.js",
      content: 'import test from "node:test"; import assert from "node:assert/strict"; test("smoke", () => assert.equal(2 + 2, 4));',
    }],
  });
}

function fakeChild(options: { code?: number; stdout?: string; stderr?: string } = {}) {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams & { start(): void };
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  child.stdin = stdin;
  child.stdout = stdout;
  child.stderr = stderr;
  child.kill = vi.fn(() => true);
  child.start = () => {
    setImmediate(() => {
      if (options.stdout) stdout.write(options.stdout);
      if (options.stderr) stderr.write(options.stderr);
      stdout.end();
      stderr.end();
      child.emit("close", options.code ?? 0, null);
    });
  };
  return child;
}

describe("local worker OCI test runner", () => {
  it("constructs a fixed, networkless, read-only, digest-pinned container invocation", () => {
    const args = buildLocalWorkerOciArguments("/tmp/apprentice-worker-test/snapshot");
    expect(args).toContain("--pull=never");
    expect(args).toContain("--network=none");
    expect(args).toContain("--read-only");
    expect(args).toContain("--cap-drop=ALL");
    expect(args).toContain("--security-opt=no-new-privileges:true");
    expect(args).toContain("--pids-limit=64");
    expect(args).toContain("--memory=512m");
    expect(args).toContain("--cpus=1");
    expect(args).toContain("--user=1000:1000");
    expect(args).toContain(LOCAL_WORKER_NODE_TEST_IMAGE);
    expect(args.at(-1)).toBe("--test");
    expect(args).not.toContain("sh");
    expect(args).not.toContain("-c");
  });

  it("verifies and stages an immutable snapshot, then invokes only the fixed test runner", async () => {
    const snapshot = archive();
    const child = fakeChild({ stdout: "tests passed" });
    const spawnMock = vi.fn((_command, args) => {
      const mountIndex = args.indexOf("--mount");
      const mount = args[mountIndex + 1];
      const source = mount?.match(/(?:^|,)src=([^,]+)/)?.[1];
      expect(source).toBeDefined();
      expect(statSync(source!).mode & 0o777).toBe(0o755);
      child.start();
      return child;
    });
    const spawnImplementation = spawnMock as unknown as NonNullable<LocalWorkerOciRunnerDependencies["spawnImplementation"]>;
    const removeContainer = vi.fn(async () => undefined);
    const temporaryDirectory = await mkdtemp(join(tmpdir(), "apprentice-runner-test-"));
    try {
      const result = await runLocalWorkerNodeTests({
        archive: snapshot.body,
        expectedArchiveSha256: snapshot.archiveSha256,
        expectedManifestSha256: snapshot.manifestSha256,
        expectedRepository: "owner/repository",
      }, {
        platform: "linux",
        temporaryDirectory,
        spawnImplementation,
        removeContainer,
      });
      expect(removeContainer).toHaveBeenCalledOnce();
      expect(result).toMatchObject({
        status: "passed",
        exitCode: 0,
        runtimeId: LOCAL_WORKER_NODE_TEST_RUNTIME_ID,
        stdout: "tests passed",
      });
      expect(spawnMock).toHaveBeenCalledOnce();
      const [command, args, options] = spawnMock.mock.calls[0] as unknown as [string, string[], { shell: boolean; env: Record<string, string> }];
      expect(command).toBe("docker");
      expect(args).toContain("--network=none");
      expect(args).toContain("--pull=never");
      expect(args.at(-1)).toBe("--test");
      expect(options.shell).toBe(false);
      expect(options.env.DOCKER_HOST).toBe("unix:///var/run/docker.sock");
      expect(options.env.DOCKER_CONFIG).toContain("docker-config");
      expect(await readdir(temporaryDirectory)).toEqual([]);
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it("fails closed without a Linux OCI runtime and never falls back to a host process", async () => {
    const snapshot = archive();
    const spawnImplementation = vi.fn() as unknown as NonNullable<LocalWorkerOciRunnerDependencies["spawnImplementation"]>;
    const result = await runLocalWorkerNodeTests({
      archive: snapshot.body,
      expectedArchiveSha256: snapshot.archiveSha256,
      expectedManifestSha256: snapshot.manifestSha256,
      expectedRepository: "owner/repository",
    }, { platform: "win32", spawnImplementation });
    expect(result.status).toBe("blocked");
    expect(spawnImplementation).not.toHaveBeenCalled();
  });

  it("stops the container when cancellation lands during process startup", async () => {
    const snapshot = archive();
    const operator = new AbortController();
    const child = fakeChild();
    child.kill = vi.fn(() => {
      queueMicrotask(() => child.emit("close", null, "SIGKILL"));
      return true;
    });
    const spawnImplementation = vi.fn(() => {
      // Simulate the narrow race between the pre-spawn check and listener setup.
      operator.abort();
      return child;
    }) as unknown as NonNullable<LocalWorkerOciRunnerDependencies["spawnImplementation"]>;
    const removeContainer = vi.fn(async () => undefined);

    const result = await runLocalWorkerNodeTests({
      archive: snapshot.body,
      expectedArchiveSha256: snapshot.archiveSha256,
      expectedManifestSha256: snapshot.manifestSha256,
      expectedRepository: "owner/repository",
      signal: operator.signal,
    }, { platform: "linux", spawnImplementation, removeContainer });

    expect(result.status).toBe("cancelled");
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(removeContainer).toHaveBeenCalledOnce();
  });

  it("rejects a tampered snapshot before starting the container", async () => {
    const snapshot = archive();
    const spawnImplementation = vi.fn() as unknown as NonNullable<LocalWorkerOciRunnerDependencies["spawnImplementation"]>;
    const result = await runLocalWorkerNodeTests({
      archive: Buffer.from("tampered"),
      expectedArchiveSha256: snapshot.archiveSha256,
      expectedManifestSha256: snapshot.manifestSha256,
      expectedRepository: "owner/repository",
    }, { platform: "linux", spawnImplementation });
    expect(result.status).toBe("blocked");
    expect(spawnImplementation).not.toHaveBeenCalled();
  });

  it("bounds combined output and kills a noisy container process", async () => {
    const snapshot = archive();
    const child = fakeChild({ stdout: "x".repeat(16_001) });
    const spawnImplementation = vi.fn(() => { child.start(); return child; }) as unknown as NonNullable<LocalWorkerOciRunnerDependencies["spawnImplementation"]>;
    const removeContainer = vi.fn(async () => undefined);
    const result = await runLocalWorkerNodeTests({
      archive: snapshot.body,
      expectedArchiveSha256: snapshot.archiveSha256,
      expectedManifestSha256: snapshot.manifestSha256,
      expectedRepository: "owner/repository",
    }, { platform: "linux", spawnImplementation, removeContainer });
    expect(result.status).toBe("blocked");
    expect(result.stderr).toContain("16 KB");
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(removeContainer).toHaveBeenCalledOnce();
  });

  it("removes temporary workspace even when forced container cleanup fails", async () => {
    const snapshot = archive();
    const child = fakeChild({ stdout: "x".repeat(16_001) });
    const spawnImplementation = vi.fn(() => { child.start(); return child; }) as unknown as NonNullable<LocalWorkerOciRunnerDependencies["spawnImplementation"]>;
    const removeContainer = vi.fn(async () => { throw new Error("cleanup failed"); });
    const temporaryDirectory = await mkdtemp(join(tmpdir(), "apprentice-runner-cleanup-test-"));
    try {
      await expect(runLocalWorkerNodeTests({
        archive: snapshot.body,
        expectedArchiveSha256: snapshot.archiveSha256,
        expectedManifestSha256: snapshot.manifestSha256,
        expectedRepository: "owner/repository",
      }, { platform: "linux", temporaryDirectory, spawnImplementation, removeContainer }))
        .rejects.toThrow(/could not be cleaned up/);
      expect(await readdir(temporaryDirectory)).toEqual([]);
      expect(removeContainer).toHaveBeenCalledOnce();
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it("reports a failed test process without treating it as a passing result", async () => {
    const snapshot = archive();
    const child = fakeChild({ code: 1, stderr: "test failure" });
    const spawnImplementation = vi.fn(() => { child.start(); return child; }) as unknown as NonNullable<LocalWorkerOciRunnerDependencies["spawnImplementation"]>;
    const removeContainer = vi.fn(async () => undefined);
    const result = await runLocalWorkerNodeTests({
      archive: snapshot.body,
      expectedArchiveSha256: snapshot.archiveSha256,
      expectedManifestSha256: snapshot.manifestSha256,
      expectedRepository: "owner/repository",
    }, { platform: "linux", spawnImplementation, removeContainer });
    expect(removeContainer).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ status: "failed", exitCode: 1, stderr: "test failure" });
  });
});
