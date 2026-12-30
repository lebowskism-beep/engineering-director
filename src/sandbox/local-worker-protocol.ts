import { z } from "zod";

export const LOCAL_WORKER_PROTOCOL_VERSION = 1 as const;
export const LOCAL_WORKER_MAX_SNAPSHOT_BYTES = 20_000_000;
export const LOCAL_WORKER_MAX_SNAPSHOT_FILES = 400;
export const LOCAL_WORKER_MAX_OUTPUT_BYTES = 16_000;
export const LOCAL_WORKER_MAX_RUNTIME_MS = 60_000;
export const LOCAL_WORKER_MAX_ARTIFACT_BYTES = 5_000_000;

const uuid = z.string().uuid();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const fencingToken = z.string().regex(/^[1-9][0-9]{0,18}$/);

export const LocalWorkerCapabilitySchema = z.literal("node_builtin_tests");
export type LocalWorkerCapability = z.infer<typeof LocalWorkerCapabilitySchema>;

/**
 * A deliberately narrow job envelope. Strict object validation rejects
 * model-supplied commands, executable paths, environment variables, and
 * unknown capability fields instead of silently ignoring them.
 */
export const LocalWorkerJobSchema = z.object({
  protocolVersion: z.literal(LOCAL_WORKER_PROTOCOL_VERSION),
  jobId: uuid,
  attemptId: uuid,
  workerId: uuid,
  tenantId: uuid,
  workspaceId: uuid,
  taskDigest: sha256,
  snapshotId: uuid,
  workspaceRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  repositoryCommit: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
  capability: LocalWorkerCapabilitySchema,
  snapshotSha256: sha256,
  snapshotBytes: z.number().int().positive().max(LOCAL_WORKER_MAX_SNAPSHOT_BYTES),
  snapshotFiles: z.number().int().positive().max(LOCAL_WORKER_MAX_SNAPSHOT_FILES),
  fencingToken,
  issuedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  leaseExpiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  heartbeatIntervalMs: z.number().int().min(1_000).max(5_000),
  maxRuntimeMs: z.number().int().min(5_000).max(LOCAL_WORKER_MAX_RUNTIME_MS),
}).strict().superRefine((job, context) => {
  const leaseDuration = job.leaseExpiresAt - job.issuedAt;
  if (leaseDuration <= 0) {
    context.addIssue({
      code: "custom",
      path: ["leaseExpiresAt"],
      message: "Worker job lease must expire after it is issued.",
    });
    return;
  }
  if (leaseDuration > job.maxRuntimeMs) {
    context.addIssue({
      code: "custom",
      path: ["maxRuntimeMs"],
      message: "Worker job lease cannot outlive its maximum runtime.",
    });
  }
  if (job.heartbeatIntervalMs >= leaseDuration) {
    context.addIssue({
      code: "custom",
      path: ["heartbeatIntervalMs"],
      message: "Worker heartbeat interval must be shorter than its lease duration.",
    });
  }
});

export type LocalWorkerJob = z.infer<typeof LocalWorkerJobSchema>;

const artifactSchema = z.object({
  name: z.string()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
  sha256,
  bytes: z.number().int().positive().max(LOCAL_WORKER_MAX_ARTIFACT_BYTES),
}).strict();

export const LocalWorkerResultSchema = z.object({
  protocolVersion: z.literal(LOCAL_WORKER_PROTOCOL_VERSION),
  jobId: uuid,
  attemptId: uuid,
  workerId: uuid,
  fencingToken,
  capability: LocalWorkerCapabilitySchema,
  status: z.enum(["passed", "failed", "blocked", "cancelled"]),
  exitCode: z.number().int().min(0).max(255).nullable(),
  snapshotSha256: sha256,
  durationMs: z.number().int().nonnegative().max(LOCAL_WORKER_MAX_RUNTIME_MS),
  runtimeId: z.string().min(1).max(120),
  stdout: z.string().max(LOCAL_WORKER_MAX_OUTPUT_BYTES),
  stderr: z.string().max(LOCAL_WORKER_MAX_OUTPUT_BYTES),
  artifacts: z.array(artifactSchema).max(8),
}).strict().superRefine((result, context) => {
  if (Buffer.byteLength(result.stdout, "utf8") > LOCAL_WORKER_MAX_OUTPUT_BYTES) {
    context.addIssue({
      code: "custom",
      path: ["stdout"],
      message: "Worker stdout exceeds the byte limit.",
    });
  }
  if (Buffer.byteLength(result.stderr, "utf8") > LOCAL_WORKER_MAX_OUTPUT_BYTES) {
    context.addIssue({
      code: "custom",
      path: ["stderr"],
      message: "Worker stderr exceeds the byte limit.",
    });
  }
  const artifactBytes = result.artifacts.reduce((total, artifact) => total + artifact.bytes, 0);
  if (artifactBytes > LOCAL_WORKER_MAX_ARTIFACT_BYTES) {
    context.addIssue({
      code: "custom",
      path: ["artifacts"],
      message: "Worker artifacts exceed the combined byte limit.",
    });
  }
  if (result.status === "passed" && result.exitCode !== 0) {
    context.addIssue({
      code: "custom",
      path: ["exitCode"],
      message: "A passed worker result must have exit code zero.",
    });
  }
  if (result.status === "failed" && (result.exitCode === null || result.exitCode === 0)) {
    context.addIssue({
      code: "custom",
      path: ["exitCode"],
      message: "A failed worker result must have a non-zero exit code.",
    });
  }
  if ((result.status === "blocked" || result.status === "cancelled") && result.exitCode !== null) {
    context.addIssue({
      code: "custom",
      path: ["exitCode"],
      message: "A blocked or cancelled worker result must not claim a process exit code.",
    });
  }
});

export type LocalWorkerResult = z.infer<typeof LocalWorkerResultSchema>;
