import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createKnowledgeSnapshot,
  validateKnowledgeSnapshot,
  type SnapshotSourceRecord,
} from "./knowledge-snapshot.js";

const records: SnapshotSourceRecord[] = [
  {
    id: "record-b",
    tenantId: "tenant-1",
    projectId: "project-1",
    kind: "test_evidence",
    observedAt: "2026-12-24T10:00:00.000Z",
    sourceRevision: "commit-b",
    payload: { result: "passed", details: { durationMs: 125, suite: "unit" } },
  },
  {
    id: "record-a",
    tenantId: "tenant-1",
    projectId: "project-1",
    kind: "project_memory",
    observedAt: "2026-12-24T09:00:00.000Z",
    payload: { content: "Verified project fact", tags: ["architecture", "verified"] },
  },
];

const input = {
  snapshotId: "snapshot-1",
  tenantId: "tenant-1",
  projectId: "project-1",
  createdAt: "2026-12-24T12:00:00.000Z",
  records,
};

describe("portable Knowledge Synthesis snapshots", () => {
  it("exports deterministic canonical JSONL with a verifiable manifest checksum", () => {
    const first = createKnowledgeSnapshot(input);
    const second = createKnowledgeSnapshot({ ...input, records: [...records].reverse() });
    expect(first).toEqual(second);
    expect(first.manifest.sourceRecordIds).toEqual(["record-a", "record-b"]);
    expect(validateKnowledgeSnapshot(first)).toEqual([]);
  });

  it("rejects cross-tenant, cross-project, duplicate, and invalid source records", () => {
    expect(() => createKnowledgeSnapshot({
      ...input,
      records: [...records, { ...records[0], id: "foreign", tenantId: "tenant-2" }],
    })).toThrow("snapshot_record_invalid_or_out_of_scope");
    expect(() => createKnowledgeSnapshot({
      ...input,
      records: [...records, { ...records[0], id: records[0].id }],
    })).toThrow("snapshot_duplicate_record_id");
    expect(() => createKnowledgeSnapshot({
      ...input,
      records: [{ ...records[0], observedAt: "not-a-date" }],
    })).toThrow("snapshot_record_invalid_or_out_of_scope");
  });

  it("rejects cyclic, non-JSON, and oversized payloads", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => createKnowledgeSnapshot({
      ...input,
      records: [{ ...records[0], payload: cyclic as never }],
    })).toThrow("snapshot_payload_contains_cycle");
    expect(() => createKnowledgeSnapshot({
      ...input,
      records: [{ ...records[0], payload: { value: Number.NaN } }],
    })).toThrow("snapshot_payload_contains_non_finite_number");
    expect(() => createKnowledgeSnapshot({
      ...input,
      maxBytes: 10,
    })).toThrow("snapshot_byte_limit_exceeded");
  });

  it("detects payload tampering and non-canonical record order", () => {
    const snapshot = createKnowledgeSnapshot(input);
    expect(validateKnowledgeSnapshot({
      ...snapshot,
      jsonl: snapshot.jsonl.replace("passed", "failed"),
    })).toContain("snapshot_checksum_mismatch");
    expect(validateKnowledgeSnapshot({
      ...snapshot,
      jsonl: snapshot.jsonl.replace('"id":"record-a","kind":"project_memory"', '"kind":"project_memory","id":"record-a"'),
    })).toContain("snapshot_checksum_mismatch");
  });

  it("rejects credential material before it enters a portable snapshot", () => {
    expect(() => createKnowledgeSnapshot({
      ...input,
      records: [{
        ...records[0],
        payload: { configuration: "api_key=supersecretvalue" },
      }],
    })).toThrow("snapshot_credential_material_rejected");
  });

  it("rejects a credential-bearing snapshot even when its checksum is recomputed", () => {
    const clean = createKnowledgeSnapshot(input);
    const jsonl = clean.jsonl.replace("passed", "api_key=supersecretvalue");
    const checksumSha256 = createHash("sha256").update(jsonl, "utf8").digest("hex");
    expect(validateKnowledgeSnapshot({
      manifest: { ...clean.manifest, checksumSha256 },
      jsonl,
    })).toContain("snapshot_credential_material_rejected");
  });

  it("rejects malformed imported manifests without throwing", () => {
    const clean = createKnowledgeSnapshot(input);
    expect(validateKnowledgeSnapshot({
      manifest: { ...clean.manifest, sourceRecordIds: null as never },
      jsonl: clean.jsonl,
    })).toContain("invalid_snapshot_manifest");
  });

  it("enforces hard record and byte bounds", () => {
    expect(() => createKnowledgeSnapshot({
      ...input,
      maxRecords: 1,
    })).toThrow("snapshot_record_count_out_of_range");
    expect(() => createKnowledgeSnapshot({
      ...input,
      maxBytes: 25 * 1024 * 1024 + 1,
    })).toThrow("snapshot_byte_limit_out_of_range");
  });
});
