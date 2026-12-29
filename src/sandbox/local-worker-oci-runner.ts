import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import {
  decodeWorkspaceSnapshotArchive,
  type DecodedWorkspaceSnapshot,
} from "./workspace-snapshot-archive.js";

export const LOCAL_WORKER_NODE_TEST_IMAGE =
  "node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5";
export const LOCAL_WORKER_NODE_TEST_RUNTIME_ID =
  "oci:sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5";
const MAX_RUNTIME_MS = 60_000;
const MAX_OUTPUT_BYTES = 16_000;
const MAX_SNAPSHOT_BYTES = 20_000_000;

export interface LocalWorkerOciTestResult {
  status: "passed" | "failed" | "blocked" | "cancelled";
  exitCode: number | null;
  durationMs: number;
  runtimeId: string;
  stdout: string;
  stderr: string;
}

export interface LocalWorkerOciRunnerInput {
  archive: Buffer;
  expectedArchiveSha256: string;
  expectedManifestSha256: string;
  expectedRepository: string;
  signal?: AbortSignal;
}

type LocalWorkerSpawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

export interface LocalWorkerOciRunnerDependencies {
  spawnImplementation?: LocalWorkerSpawn;
  platform?: NodeJS.Platform;
  temporaryDirectory?: string;
  removeContainer?: (containerName: string) => Promise<void>;
}

function createBlocked(message: string, startedAt: number): LocalWorkerOciTestResult {
  return {
    status: "blocked",
    exitCode: null,
    durationMs: Math.min(MAX_RUNTIME_MS, Math.max(0, Math.floor(performance.now() - startedAt))),
    runtimeId: LOCAL_WORKER_NODE_TEST_RUNTIME_ID,
    stdout: "",
    stderr: message.slice(0, MAX_OUTPUT_BYTES),
  };
}

function snapshotPath(root: string, filePath: string): string {
  const target = resolve(root, filePath);
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || resolve(root, rel) !== target) {
    throw new Error("Snapshot path escapes its isolated workspace.");
  }
  return target;
}

async function stageSnapshot(root: string, decoded: DecodedWorkspaceSnapshot): Promise<void> {
  for (const file of decoded.files) {
    const target = snapshotPath(root, file.path);
    await mkdir(dirname(target), { recursive: true, mode: 0o755 });
    await writeFile(target, file.content, { encoding: "utf8", flag: "wx", mode: 0o444 });
  }
}

export function buildLocalWorkerOciArguments(snapshotDirectory: string, containerName = "apprentice-worker-default"): string[] {
  return [
    "run",
    "--rm",
    "--name",
    containerName,
    "--pull=never",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--pids-limit=64",
    "--memory=512m",
    "--cpus=1",
    "--user=1000:1000",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,nodev,size=16m",
    "--mount",
    `type=bind,src=${snapshotDirectory},dst=/workspace,readonly`,
    "--workdir",
    "/workspace",
    "--entrypoint=node",
    LOCAL_WORKER_NODE_TEST_IMAGE,
    "--test",
  ];
}

/**
 * Executes only Node's built-in test runner inside a locally installed,
 * digest-pinned OCI image. It never pulls an image, opens network access,
 * mounts host credentials, or accepts command/environment overrides.
 */

async function removeLocalWorkerContainer(containerName: string, dockerConfigDirectory: string): Promise<void> {
  await new Promise<void>((resolveCleanup, rejectCleanup) => {
    const child = spawn("docker", ["rm", "--force", containerName], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"] as const,
      env: {
        NODE_ENV: "production" as const,
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        DOCKER_HOST: "unix:///var/run/docker.sock",
        DOCKER_CONFIG: dockerConfigDirectory,
      },
    });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectCleanup(new Error("The cancelled worker container could not be stopped within the cleanup limit."));
    }, 5_000);
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr = (stderr + Buffer.from(chunk).toString("utf8")).slice(-2_000);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      rejectCleanup(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0 || /no such container/i.test(stderr)) {
        resolveCleanup();
      } else {
        rejectCleanup(new Error("The cancelled worker container could not be removed."));
      }
    });
  });
}

export async function runLocalWorkerNodeTests(
  input: LocalWorkerOciRunnerInput,
  dependencies: LocalWorkerOciRunnerDependencies = {},
): Promise<LocalWorkerOciTestResult> {
  const startedAt = performance.now();
  if (input.signal?.aborted) return createBlocked("Worker job was cancelled before execution.", startedAt);
  if (input.archive.byteLength < 1 || input.archive.byteLength > MAX_SNAPSHOT_BYTES) {
    return createBlocked("Workspace snapshot is outside the permitted size limit.", startedAt);
  }
  if ((dependencies.platform ?? process.platform) !== "linux") {
    return createBlocked("The isolated OCI worker currently requires Linux or a Linux-based WSL2 runtime.", startedAt);
  }

  let decoded: DecodedWorkspaceSnapshot;
  try {
    decoded = decodeWorkspaceSnapshotArchive({
      body: input.archive,
      expectedArchiveSha256: input.expectedArchiveSha256,
      expectedManifestSha256: input.expectedManifestSha256,
      expectedRepository: input.expectedRepository,
    });
  } catch {
    return createBlocked("Workspace snapshot integrity verification failed.", startedAt);
  }

  const root = await mkdtemp(resolve(dependencies.temporaryDirectory ?? tmpdir(), "apprentice-worker-"));
  const containerName = `apprentice-worker-${randomUUID()}`;
  const snapshotDirectory = resolve(root, "snapshot");
  const dockerConfigDirectory = resolve(root, "docker-config");
  let child: ChildProcess | null = null;
  let containerMayExist = false;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;
  let timedOut = false;
  let outputExceeded = false;
  let onAbort: (() => void) | null = null;
  let stdoutBytes = 0;
  let stderrBytes = 0;
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];

  try {
    await mkdir(snapshotDirectory, { recursive: true, mode: 0o700 });
    await mkdir(dockerConfigDirectory, { recursive: true, mode: 0o700 });
    await stageSnapshot(snapshotDirectory, decoded);
    // The container runs as UID 1000, not root. Make the bind-mount root
    // traversable while keeping every staged file read-only.
    await chmod(snapshotDirectory, 0o755);
    if (input.signal?.aborted) {
      return createBlocked("Worker job was cancelled before container start.", startedAt);
    }

    const spawnImplementation: LocalWorkerSpawn = dependencies.spawnImplementation ?? ((command, args, options) => spawn(command, args, options));
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "production" as const,
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      DOCKER_HOST: "unix:///var/run/docker.sock",
      DOCKER_CONFIG: dockerConfigDirectory,
    };
    const processChild = spawnImplementation("docker", buildLocalWorkerOciArguments(snapshotDirectory, containerName), {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"] as const,
      env,
    });
    child = processChild;
    containerMayExist = true;
    if (!processChild.stdout || !processChild.stderr) {
      throw new Error("The local OCI process streams could not be opened.");
    }
    const stdoutStream = processChild.stdout;
    const stderrStream = processChild.stderr;

    const stop = (reason: "cancelled" | "timeout" | "output") => {
      if (reason === "cancelled") cancelled = true;
      if (reason === "timeout") timedOut = true;
      if (reason === "output") outputExceeded = true;
      processChild.kill("SIGKILL");
    };

    onAbort = () => stop("cancelled");
    input.signal?.addEventListener("abort", onAbort, { once: true });
    // Abort may land after the pre-spawn check but before this listener exists.
    // Recheck synchronously so that race cannot leave an unowned container running.
    if (input.signal?.aborted) stop("cancelled");
    timeout = setTimeout(() => stop("timeout"), MAX_RUNTIME_MS);

    stdoutStream.on("data", (chunk: Buffer | string) => {
      const bytes = Buffer.from(chunk);
      stdoutBytes += bytes.byteLength;
      if (stdoutBytes + stderrBytes > MAX_OUTPUT_BYTES) {
        stop("output");
        return;
      }
      stdout.push(bytes);
    });
    stderrStream.on("data", (chunk: Buffer | string) => {
      const bytes = Buffer.from(chunk);
      stderrBytes += bytes.byteLength;
      if (stdoutBytes + stderrBytes > MAX_OUTPUT_BYTES) {
        stop("output");
        return;
      }
      stderr.push(bytes);
    });

    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit, reject) => {
      processChild.once("error", reject);
      processChild.once("close", (code, signal) => resolveExit({ code, signal }));
    });
    const durationMs = Math.min(MAX_RUNTIME_MS, Math.max(0, Math.floor(performance.now() - startedAt)));
    const out = Buffer.concat(stdout).toString("utf8");
    const err = Buffer.concat(stderr).toString("utf8");

    if (cancelled) return { status: "cancelled", exitCode: null, durationMs, runtimeId: LOCAL_WORKER_NODE_TEST_RUNTIME_ID, stdout: out, stderr: err };
    if (timedOut) return { status: "failed", exitCode: 124, durationMs, runtimeId: LOCAL_WORKER_NODE_TEST_RUNTIME_ID, stdout: out, stderr: "Worker test execution exceeded its 60-second limit." };
    if (outputExceeded) return { status: "blocked", exitCode: null, durationMs, runtimeId: LOCAL_WORKER_NODE_TEST_RUNTIME_ID, stdout: out, stderr: "Worker output exceeded the 16 KB combined limit." };
    if (exit.code === 0) return { status: "passed", exitCode: 0, durationMs, runtimeId: LOCAL_WORKER_NODE_TEST_RUNTIME_ID, stdout: out, stderr: err };
    if (exit.code === null) return { status: "blocked", exitCode: null, durationMs, runtimeId: LOCAL_WORKER_NODE_TEST_RUNTIME_ID, stdout: out, stderr: "The local OCI runtime did not complete normally." };
    return { status: "failed", exitCode: Math.max(1, Math.min(255, exit.code)), durationMs, runtimeId: LOCAL_WORKER_NODE_TEST_RUNTIME_ID, stdout: out, stderr: err };
  } catch (error) {
    child?.kill("SIGKILL");
    const message = error instanceof Error && error.message.includes("ENOENT")
      ? "The local Docker CLI or daemon is unavailable. No host-process fallback was attempted."
      : "The isolated local worker runtime could not be started.";
    return createBlocked(message, startedAt);
  } finally {
    if (timeout) clearTimeout(timeout);
    if (onAbort) input.signal?.removeEventListener("abort", onAbort);
    let cleanupFailed = false;
    if (child && containerMayExist) {
      try {
        if (dependencies.removeContainer) {
          await dependencies.removeContainer(containerName);
        } else {
          await removeLocalWorkerContainer(containerName, dockerConfigDirectory);
        }
      } catch {
        cleanupFailed = true;
      }
    }
    try {
      await rm(root, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
    } catch {
      cleanupFailed = true;
    }
    if (cleanupFailed) {
      throw new Error("The isolated worker container or workspace could not be cleaned up; no result may be accepted.");
    }
  }
}
