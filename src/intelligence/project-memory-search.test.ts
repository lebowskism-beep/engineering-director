import { describe, expect, it } from "vitest";
import { rankProjectMemory } from "./project-memory-search.js";
import type { ProjectMemoryRecord } from "./project-memory.js";

function memory(
  id: string,
  content: string,
  overrides: Partial<ProjectMemoryRecord> = {},
): ProjectMemoryRecord {
  return {
    id,
    tenantId: "tenant-a",
    projectId: "workspace-a",
    kind: "project_fact",
    content,
    evidenceKind: "source_backed",
    sourceId: `repo:${id}`,
    sourceRevision: "abc123",
    observedAt: new Date().toISOString(),
    sensitivity: "project_confidential",
    status: "active",
    tokenEstimate: 20,
    ...overrides,
  };
}

describe("rankProjectMemory", () => {
  it("ranks records by lexical relevance and returns a bounded result set", () => {
    const results = rankProjectMemory([
      memory("weak", "The workspace uses a modern runtime."),
      memory("strong", "Apprentice chat memory preserves conversation decisions and user preferences."),
      memory("other", "The deployment pipeline runs tests."),
    ], "Apprentice chat memory decisions", 2);

    expect(results.map((item) => item.record.id)).toEqual(["strong", "weak"]);
    expect(results[0]!.score).toBeGreaterThan(results[1]!.score);
  });

  it("prefers explicit user constraints over inferred hypotheses at equal relevance", () => {
    const results = rankProjectMemory([
      memory("hypothesis", "Never merge this branch without review.", {
        kind: "hypothesis",
        evidenceKind: "inferred",
      }),
      memory("constraint", "Never merge this branch without review.", {
        kind: "user_constraint",
        evidenceKind: "explicit_user",
      }),
    ], "Never merge this branch without review.");

    expect(results[0]!.record.id).toBe("constraint");
  });

  it("returns no results for empty, punctuation-only, or invalid requests", () => {
    const records = [memory("one", "Apprentice stores project decisions.")];
    expect(rankProjectMemory(records, "")).toEqual([]);
    expect(rankProjectMemory(records, "!!!")).toEqual([]);
    expect(rankProjectMemory(records, "Apprentice", 0)).toEqual([]);
    expect(rankProjectMemory(records, "x".repeat(1_001))).toEqual([]);
  });

  it("uses deterministic tie-breaking by record ID for equal timestamps and scores", () => {
    const observedAt = new Date().toISOString();
    const results = rankProjectMemory([
      memory("z-record", "Apprentice chat context", { observedAt }),
      memory("a-record", "Apprentice chat context", { observedAt }),
    ], "Apprentice chat context");

    expect(results.map((item) => item.record.id)).toEqual(["a-record", "z-record"]);
  });
});
