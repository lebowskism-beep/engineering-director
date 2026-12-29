import { createHash } from "node:crypto";
import { z } from "zod";

const UUID = z.string().uuid();
const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
const SAFE_RELATIVE_PATH = z.string().min(1).max(500).refine((path) => {
  if (path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:/.test(path)) return false;
  if (path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every((segment) =>
    segment.length > 0 && segment !== "." && segment !== ".." &&
    !/^[\u0000-\u001f\u007f]+$/.test(segment),
  );
}, "Path must be a normalized relative workspace path.");

export const NovaLaneAssignmentSchema = z.object({
  protocolVersion: z.literal(1),
  assignmentId: UUID,
  projectId: UUID,
  taskId: UUID,
  tenantId: UUID,
  workspaceId: UUID,
  correlationId: UUID,
  idempotencyKey: z.string().min(1).max(200),
  laneId: z.literal("nova"),
  transport: z.enum(["interactive-handoff", "direct-free-provider"]),
  billingPolicy: z.literal("free-only"),
  privacyClass: z.enum(["public", "project-confidential"]),
  baseRevision: z.number().int().nonnegative(),
  baseCommit: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
  snapshotSha256: SHA256,
  objective: z.string().min(1).max(12_000),
  acceptanceCriteria: z.array(z.string().min(1).max(1_000)).min(1).max(50),
  constraints: z.array(z.string().min(1).max(1_000)).max(50),
  contextFiles: z.array(z.object({
    path: SAFE_RELATIVE_PATH,
    sha256: SHA256,
  }).strict()).max(100),
  allowedPaths: z.array(SAFE_RELATIVE_PATH).min(1).max(100),
  excludedPaths: z.array(SAFE_RELATIVE_PATH).max(100),
  maxPatchFiles: z.number().int().min(1).max(64),
  maxPatchBytes: z.number().int().min(1_024).max(2_000_000),
  expiresAt: z.string().datetime({ offset: true }),
}).strict();

export type NovaLaneAssignment = z.infer<typeof NovaLaneAssignmentSchema>;

const NovaPatchFileSchema = z.object({
  path: SAFE_RELATIVE_PATH,
  operation: z.enum(["add", "update", "delete"]),
  baseSha256: SHA256.optional(),
  content: z.string().max(1_000_000).optional(),
  contentSha256: SHA256.optional(),
}).strict().superRefine((file, context) => {
  if (file.operation === "add") {
    if (file.baseSha256 !== undefined) context.addIssue({ code: "custom", path: ["baseSha256"], message: "New files cannot claim an existing base digest." });
    if (file.content === undefined || file.contentSha256 === undefined) context.addIssue({ code: "custom", path: ["content"], message: "New files require content and its digest." });
  } else if (file.operation === "update") {
    if (file.baseSha256 === undefined || file.content === undefined || file.contentSha256 === undefined) {
      context.addIssue({ code: "custom", message: "Updates require a base digest, replacement content, and content digest." });
    }
  } else if (file.baseSha256 === undefined || file.content !== undefined || file.contentSha256 !== undefined) {
    context.addIssue({ code: "custom", message: "Deletes require only the existing base digest." });
  }
  if (file.content !== undefined && file.contentSha256 !== createHash("sha256").update(file.content, "utf8").digest("hex")) {
    context.addIssue({ code: "custom", path: ["contentSha256"], message: "Patch content digest does not match its bytes." });
  }
});

export const NovaLaneResultSchema = z.object({
  protocolVersion: z.literal(1),
  assignmentId: UUID,
  projectId: UUID,
  taskId: UUID,
  correlationId: UUID,
  baseSnapshotSha256: SHA256,
  outcome: z.enum(["completed", "blocked", "failed", "awaiting_input"]),
  summary: z.string().min(1).max(4_000),
  patches: z.array(NovaPatchFileSchema).max(64),
  testReports: z.array(z.object({
    command: z.string().min(1).max(1_000),
    exitCode: z.number().int().min(-1).max(255).nullable(),
    stdout: z.string().max(16_000),
    stderr: z.string().max(16_000),
    executionClaim: z.literal("self-reported"),
  }).strict()).max(20),
  limitations: z.array(z.string().min(1).max(1_000)).max(50),
  completedAt: z.string().datetime({ offset: true }),
}).strict().superRefine((result, context) => {
  const paths = result.patches.map((patch) => patch.path);
  if (new Set(paths).size !== paths.length) {
    context.addIssue({ code: "custom", path: ["patches"], message: "A result cannot modify the same path more than once." });
  }
  const totalBytes = result.patches.reduce((sum, patch) => sum + (patch.content ? Buffer.byteLength(patch.content, "utf8") : 0), 0);
  if (totalBytes > 2_000_000) {
    context.addIssue({ code: "custom", path: ["patches"], message: "Patch content exceeds the protocol-wide byte limit." });
  }
  if (result.outcome !== "completed" && result.patches.length > 0) {
    context.addIssue({ code: "custom", path: ["patches"], message: "Non-completed results cannot carry applicable patches." });
  }
});

export type NovaLaneResult = z.infer<typeof NovaLaneResultSchema>;

/**
 * Validates transport data only. The caller must still check assignment expiry,
 * tenant/workspace authorization, base snapshot identity, excluded paths,
 * secret scanning, patch application, and independent test execution.
 */
export function validateNovaLaneResult(
  assignment: NovaLaneAssignment,
  candidate: unknown,
): NovaLaneResult {
  const parsedAssignment = NovaLaneAssignmentSchema.parse(assignment);
  const result = NovaLaneResultSchema.parse(candidate);
  if (
    result.assignmentId !== parsedAssignment.assignmentId ||
    result.projectId !== parsedAssignment.projectId ||
    result.taskId !== parsedAssignment.taskId ||
    result.correlationId !== parsedAssignment.correlationId ||
    result.baseSnapshotSha256 !== parsedAssignment.snapshotSha256
  ) {
    throw new Error("Nova result does not match its assigned task and immutable base snapshot.");
  }
  if (Date.parse(result.completedAt) > Date.parse(parsedAssignment.expiresAt)) {
    throw new Error("Nova result was completed after the assignment expired.");
  }
  if (result.patches.length > parsedAssignment.maxPatchFiles) {
    throw new Error("Nova result exceeds the assignment's patch file limit.");
  }
  const patchBytes = result.patches.reduce((sum, patch) => sum + (patch.content ? Buffer.byteLength(patch.content, "utf8") : 0), 0);
  if (patchBytes > parsedAssignment.maxPatchBytes) {
    throw new Error("Nova result exceeds the assignment's patch byte limit.");
  }
  const allowed = parsedAssignment.allowedPaths;
  if (result.patches.some((patch) =>
    !allowed.some((root) => patch.path === root || patch.path.startsWith(`${root}/`))
  )) {
    throw new Error("Nova result modifies a path outside the assignment's allowed roots.");
  }
  const excluded = parsedAssignment.excludedPaths;
  if (result.patches.some((patch) =>
    excluded.some((root) => patch.path === root || patch.path.startsWith(`${root}/`))
  )) {
    throw new Error("Nova result modifies a path excluded by the assignment.");
  }
  return result;
}
