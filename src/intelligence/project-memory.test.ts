import { describe, expect, it } from "vitest";
import {
  assembleMemoryContext,
  canOverrideMemory,
  containsCredentialMaterial,
  isMemoryStale,
  retrieveProjectMemory,
  validateProjectMemoryRecord,
  type ProjectMemoryRecord,
} from "./project-memory.js";

function memory(id: string, overrides: Partial<ProjectMemoryRecord> = {}): ProjectMemoryRecord {
  return {
    id,
    tenantId: "tenant-1",
    projectId: "project-1",
    kind: "project_fact",
    content: `Verified fact ${id}`,
    evidenceKind: "source_backed",
    sourceId: `repo:${id}`,
    sourceRevision: "rev-1",
    observedAt: "2026-12-24T00:00:00.000Z",
    sensitivity: "project_confidential",
    status: "active",
    tokenEstimate: 20,
    ...overrides,
  };
}

describe("provenance-aware project memory", () => {
  it("requires tenant/project scope and provenance and rejects credentials", () => {
    expect(validateProjectMemoryRecord(memory("a"))).toEqual([]);
    expect(validateProjectMemoryRecord(memory("bad", {
      content: "use api_key=supersecretvalue",
    }))).toContain("credential_material_rejected");
    expect(containsCredentialMaterial("-----BEGIN RSA PRIVATE KEY-----")).toBe(true);
    expect(validateProjectMemoryRecord(memory("missing", {
      sourceId: "",
    }))).toContain("missing_content_or_provenance");
  });

  it("requires explicit evidence for user constraints and labels hypotheses as inferred", () => {
    expect(validateProjectMemoryRecord(memory("constraint", {
      kind: "user_constraint",
      evidenceKind: "inferred",
    }))).toContain("user_constraint_requires_explicit_evidence");
    expect(validateProjectMemoryRecord(memory("hypothesis", {
      kind: "hypothesis",
      evidenceKind: "source_backed",
    }))).toContain("hypothesis_must_be_labeled_inferred");
  });

  it("isolates retrieval by tenant, project, sensitivity, and lifecycle status", () => {
    const records = [
      memory("visible"),
      memory("other-tenant", { tenantId: "tenant-2" }),
      memory("other-project", { projectId: "project-2" }),
      memory("sensitive", { sensitivity: "sensitive" }),
      memory("archived", { status: "archived" }),
      memory("invalid", { content: "postgres://user:password@host/db" }),
    ];
    expect(retrieveProjectMemory(records, {
      tenantId: "tenant-1",
      projectId: "project-1",
      allowedSensitivity: ["project_confidential"],
    }).map((item) => item.id)).toEqual(["visible"]);
    expect(retrieveProjectMemory(records, {
      tenantId: "tenant-1",
      projectId: "project-1",
      allowedSensitivity: ["project_confidential"],
      includeArchived: true,
    }).map((item) => item.id)).toEqual(["visible", "archived"]);
  });

  it("marks source and test evidence stale when their source revision changes", () => {
    expect(isMemoryStale(memory("source"), "rev-2")).toBe(true);
    expect(isMemoryStale(memory("test", { evidenceKind: "test_backed" }), "rev-2")).toBe(true);
    expect(isMemoryStale(memory("explicit", { evidenceKind: "explicit_user" }), "rev-2")).toBe(false);
    expect(isMemoryStale(memory("unversioned", { sourceRevision: undefined }), "rev-2")).toBe(false);
  });

  it("prevents inferred claims from overriding explicit user instructions", () => {
    const explicit = memory("explicit", {
      kind: "user_constraint",
      evidenceKind: "explicit_user",
    });
    expect(canOverrideMemory(memory("inferred", { evidenceKind: "inferred" }), explicit)).toBe(false);
    expect(canOverrideMemory(memory("other-tenant", { tenantId: "tenant-2" }), explicit)).toBe(false);
    expect(canOverrideMemory(memory("new-explicit", { evidenceKind: "explicit_user" }), explicit)).toBe(true);
  });

  it("assembles deterministic context within a strict token budget", () => {
    const items = [
      { record: memory("low", { tokenEstimate: 30 }), relevance: 0.2 },
      { record: memory("high", { tokenEstimate: 20 }), relevance: 0.9 },
      { record: memory("medium", { tokenEstimate: 20 }), relevance: 0.6 },
      { record: memory("too-large", { tokenEstimate: 50 }), relevance: 0.5 },
      { record: memory("archived", { status: "archived" }), relevance: 1 },
    ];
    expect(assembleMemoryContext(items, 40, {
      tenantId: "tenant-1",
      projectId: "project-1",
      allowedSensitivity: ["project_confidential"],
    }).map((item) => item.id)).toEqual(["high", "medium"]);
    expect(assembleMemoryContext(items, 0, {
      tenantId: "tenant-1",
      projectId: "project-1",
      allowedSensitivity: ["project_confidential"],
    })).toEqual([]);
    expect(assembleMemoryContext(items, 20, {
      tenantId: "tenant-1",
      projectId: "project-1",
      allowedSensitivity: ["project_confidential"],
    }).map((item) => item.id)).toEqual(["high"]);
  });

  it("never mixes tenant, project, or disallowed-sensitivity records into assembled context", () => {
    const items = [
      { record: memory("same-scope"), relevance: 1 },
      { record: memory("other-tenant", { tenantId: "tenant-2" }), relevance: 2 },
      { record: memory("other-project", { projectId: "project-2" }), relevance: 3 },
      { record: memory("sensitive", { sensitivity: "sensitive" }), relevance: 4 },
    ];
    expect(assembleMemoryContext(items, 100, {
      tenantId: "tenant-1",
      projectId: "project-1",
      allowedSensitivity: ["project_confidential"],
    }).map((item) => item.id)).toEqual(["same-scope"]);
    expect(assembleMemoryContext(items, 100, {
      tenantId: "tenant-1",
      projectId: "project-1",
      allowedSensitivity: [],
    })).toEqual([]);
  });
});
