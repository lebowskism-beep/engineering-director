import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  NovaLaneAssignmentSchema,
  NovaLaneResultSchema,
  validateNovaLaneResult,
  type NovaLaneAssignment,
} from "./nova-lane-contract.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

function assignment(overrides: Partial<NovaLaneAssignment> = {}): NovaLaneAssignment {
  return {
    protocolVersion: 1,
    assignmentId: "10000000-0000-4000-8000-000000000001",
    projectId: "20000000-0000-4000-8000-000000000002",
    taskId: "30000000-0000-4000-8000-000000000003",
    tenantId: "40000000-0000-4000-8000-000000000004",
    workspaceId: "50000000-0000-4000-8000-000000000005",
    correlationId: "60000000-0000-4000-8000-000000000006",
    idempotencyKey: "nova-task-1",
    laneId: "nova",
    transport: "interactive-handoff",
    billingPolicy: "free-only",
    privacyClass: "project-confidential",
    baseRevision: 7,
    baseCommit: "a".repeat(40),
    snapshotSha256: "b".repeat(64),
    objective: "Fix the task scheduler regression.",
    acceptanceCriteria: ["The regression test passes."],
    constraints: ["Do not change database migrations."],
    contextFiles: [{ path: "src/scheduler.ts", sha256: "c".repeat(64) }],
    allowedPaths: ["src"],
    excludedPaths: ["db/migrations"],
    maxPatchFiles: 8,
    maxPatchBytes: 100_000,
    expiresAt: "2026-12-29T23:00:00.000Z",
    ...overrides,
  };
}

function result(a: NovaLaneAssignment, overrides: Record<string, unknown> = {}) {
  const content = "export const scheduler = true;\n";
  return {
    protocolVersion: 1,
    assignmentId: a.assignmentId,
    projectId: a.projectId,
    taskId: a.taskId,
    correlationId: a.correlationId,
    baseSnapshotSha256: a.snapshotSha256,
    outcome: "completed",
    summary: "Fixed the scheduler regression.",
    patches: [{
      path: "src/scheduler.ts",
      operation: "update",
      baseSha256: "d".repeat(64),
      content,
      contentSha256: digest(content),
    }],
    testReports: [{
      command: "pnpm test -- scheduler",
      exitCode: 0,
      stdout: "1 test passed",
      stderr: "",
      executionClaim: "self-reported",
    }],
    limitations: [],
    completedAt: "2026-12-29T22:00:00.000Z",
    ...overrides,
  };
}

describe("Nova lane contract", () => {
  it("accepts a bounded free-only assignment", () => {
    expect(NovaLaneAssignmentSchema.parse(assignment()).billingPolicy).toBe("free-only");
  });

  it("rejects paid billing policy and unknown assignment fields", () => {
    expect(NovaLaneAssignmentSchema.safeParse({ ...assignment(), billingPolicy: "paid-approved" }).success).toBe(false);
    expect(NovaLaneAssignmentSchema.safeParse({ ...assignment(), shellCommand: "rm -rf /" }).success).toBe(false);
    expect(NovaLaneAssignmentSchema.safeParse({ ...assignment(), privacyClass: "sensitive" }).success).toBe(false);
  });

  it("rejects absolute and traversal paths", () => {
    for (const path of ["../secrets.env", "/etc/passwd", "C:/private/key", "src/../../secret"]) {
      expect(NovaLaneAssignmentSchema.safeParse(assignment({
        contextFiles: [{ path, sha256: "c".repeat(64) }],
      })).success).toBe(false);
    }
  });

  it("accepts a matching patch and marks Nova test reports as self-reported", () => {
    const a = assignment();
    const parsed = validateNovaLaneResult(a, result(a));
    expect(parsed.testReports[0]?.executionClaim).toBe("self-reported");
  });

  it("rejects a result bound to a different snapshot or task", () => {
    const a = assignment();
    expect(() => validateNovaLaneResult(a, result(a, { baseSnapshotSha256: "e".repeat(64) }))).toThrow(/immutable base snapshot/);
    expect(() => validateNovaLaneResult(a, result(a, { taskId: "30000000-0000-4000-8000-000000000009" }))).toThrow(/immutable base snapshot/);
    expect(() => validateNovaLaneResult(assignment({ expiresAt: "2026-12-29T21:00:00.000Z" }), result(a))).toThrow(/assignment expired/);
  });

  it("rejects a patch with a false content digest", () => {
    const a = assignment();
    const bad = result(a) as ReturnType<typeof result>;
    const patches = bad.patches as Array<Record<string, unknown>>;
    patches[0] = { ...patches[0], contentSha256: "f".repeat(64) };
    expect(NovaLaneResultSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects duplicate paths, non-completed patches, and patch limits", () => {
    const a = assignment();
    const base = result(a);
    const patch = base.patches[0];
    expect(NovaLaneResultSchema.safeParse({ ...base, patches: [patch, patch] }).success).toBe(false);
    expect(NovaLaneResultSchema.safeParse({ ...base, outcome: "blocked" }).success).toBe(false);
    expect(() => validateNovaLaneResult(assignment({ maxPatchFiles: 0 }), base)).toThrow();
    expect(() => validateNovaLaneResult(assignment({ maxPatchBytes: 1_024 }), result(a, {
      patches: [{ ...patch, content: "x".repeat(2_000), contentSha256: digest("x".repeat(2_000)) }],
    }))).toThrow(/byte limit/);
  });

  it("rejects modifications outside allowed roots and below excluded roots", () => {
    const outside = assignment({ allowedPaths: ["agent"] });
    expect(() => validateNovaLaneResult(outside, result(outside))).toThrow(/outside the assignment's allowed roots/);
    const excluded = assignment({ allowedPaths: ["src"], excludedPaths: ["src/private"] });
    expect(() => validateNovaLaneResult(excluded, result(excluded, {
      patches: [{ ...result(excluded).patches[0], path: "src/private/credentials.ts" }],
    }))).toThrow(/excluded/);
  });
});
