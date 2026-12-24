import { createHash } from "node:crypto";
import { containsCredentialMaterial } from "./project-memory.js";
import {
  validateSnapshotManifest,
  type SnapshotManifest,
} from "./recursive-learning.js";

export type SnapshotRecordKind =
  | "project_memory"
  | "architecture_decision"
  | "task_outcome"
  | "code_change"
  | "test_evidence"
  | "operational_event";

export type SnapshotJsonValue =
  | null
  | boolean
  | number
  | string
  | SnapshotJsonValue[]
  | { [key: string]: SnapshotJsonValue };

export interface SnapshotSourceRecord {
  id: string;
  tenantId: string;
  projectId: string;
  kind: SnapshotRecordKind;
  observedAt: string;
  sourceRevision?: string;
  payload: SnapshotJsonValue;
}

export interface CreateKnowledgeSnapshotInput {
  snapshotId: string;
  tenantId: string;
  projectId: string;
  createdAt: string;
  records: SnapshotSourceRecord[];
  parentSnapshotIds?: string[];
  sourceRevision?: string;
  maxRecords?: number;
  maxBytes?: number;
}

export interface KnowledgeSnapshot {
  manifest: SnapshotManifest;
  jsonl: string;
}

const DEFAULT_MAX_RECORDS = 10_000;
const MAX_ALLOWED_RECORDS = 50_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_ALLOWED_BYTES = 25 * 1024 * 1024;

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizeJsonValue(value: unknown, ancestors = new Set<object>()): SnapshotJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("snapshot_payload_contains_non_finite_number");
    return value;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new Error("snapshot_payload_contains_cycle");
    ancestors.add(value);
    const normalized = value.map((item) => normalizeJsonValue(item, ancestors));
    ancestors.delete(value);
    return normalized;
  }
  if (typeof value === "object") {
    if (!isPlainObject(value)) throw new Error("snapshot_payload_must_use_plain_objects");
    if (ancestors.has(value)) throw new Error("snapshot_payload_contains_cycle");
    ancestors.add(value);
    const normalized: Record<string, SnapshotJsonValue> = {};
    for (const key of Object.keys(value).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (child === undefined) throw new Error("snapshot_payload_contains_undefined");
      normalized[key] = normalizeJsonValue(child, ancestors);
    }
    ancestors.delete(value);
    return normalized;
  }
  throw new Error("snapshot_payload_is_not_json_compatible");
}

function canonicalRecord(record: SnapshotSourceRecord): string {
  const normalized = normalizeJsonValue({
    id: record.id,
    tenantId: record.tenantId,
    projectId: record.projectId,
    kind: record.kind,
    observedAt: record.observedAt,
    ...(record.sourceRevision ? { sourceRevision: record.sourceRevision } : {}),
    payload: record.payload,
  });
  return JSON.stringify(normalized);
}

function validRecord(record: SnapshotSourceRecord, tenantId: string, projectId: string): boolean {
  return record !== null && typeof record === "object" &&
    typeof record.id === "string" && record.id.trim().length > 0 &&
    record.tenantId === tenantId && record.projectId === projectId &&
    ["project_memory", "architecture_decision", "task_outcome", "code_change", "test_evidence", "operational_event"].includes(record.kind) &&
    typeof record.observedAt === "string" && Number.isFinite(Date.parse(record.observedAt));
}

export function createKnowledgeSnapshot(input: CreateKnowledgeSnapshotInput): KnowledgeSnapshot {
  const maxRecords = input.maxRecords ?? DEFAULT_MAX_RECORDS;
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_BYTES;
  if (
    typeof input.snapshotId !== "string" || !input.snapshotId.trim() ||
    typeof input.tenantId !== "string" || !input.tenantId.trim() ||
    typeof input.projectId !== "string" || !input.projectId.trim()
  ) {
    throw new Error("snapshot_identity_and_scope_required");
  }
  if (!Number.isFinite(Date.parse(input.createdAt))) throw new Error("invalid_snapshot_created_at");
  if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_ALLOWED_RECORDS) {
    throw new RangeError("snapshot_record_limit_out_of_range");
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_ALLOWED_BYTES) {
    throw new RangeError("snapshot_byte_limit_out_of_range");
  }
  if (!Array.isArray(input.records) || input.records.length === 0 || input.records.length > maxRecords) {
    throw new Error("snapshot_record_count_out_of_range");
  }

  const records = [...input.records];
  for (const record of records) {
    if (!validRecord(record, input.tenantId, input.projectId)) {
      throw new Error("snapshot_record_invalid_or_out_of_scope");
    }
  }
  records.sort((a, b) => a.id.localeCompare(b.id));
  const ids = new Set<string>();
  for (const record of records) {
    if (ids.has(record.id)) throw new Error("snapshot_duplicate_record_id");
    ids.add(record.id);
  }

  const jsonl = records.map(canonicalRecord).join("\n") + "\n";
  if (containsCredentialMaterial(jsonl)) throw new Error("snapshot_credential_material_rejected");
  if (Buffer.byteLength(jsonl, "utf8") > maxBytes) throw new Error("snapshot_byte_limit_exceeded");
  if (
    input.parentSnapshotIds !== undefined &&
    (!Array.isArray(input.parentSnapshotIds) ||
      input.parentSnapshotIds.some((id) => typeof id !== "string" || !id.trim()))
  ) {
    throw new Error("invalid_parent_snapshot_ids");
  }
  const manifest: SnapshotManifest = {
    schemaVersion: 1,
    snapshotId: input.snapshotId,
    tenantId: input.tenantId,
    projectId: input.projectId,
    createdAt: input.createdAt,
    sourceRecordIds: records.map((record) => record.id),
    ...(input.sourceRevision ? { sourceRevision: input.sourceRevision } : {}),
    checksumSha256: createHash("sha256").update(jsonl, "utf8").digest("hex"),
    parentSnapshotIds: [...(input.parentSnapshotIds ?? [])].sort(),
  };
  const errors = validateSnapshotManifest(manifest);
  if (errors.length > 0) throw new Error(`invalid_snapshot_manifest:${errors.join(",")}`);
  return { manifest, jsonl };
}

export function validateKnowledgeSnapshot(snapshot: KnowledgeSnapshot): string[] {
  if (!snapshot || typeof snapshot !== "object" || !snapshot.manifest ||
      typeof snapshot.manifest !== "object") return ["invalid_snapshot_manifest"];
  const manifest = snapshot.manifest;
  if (
    manifest.schemaVersion !== 1 ||
    typeof manifest.snapshotId !== "string" ||
    typeof manifest.tenantId !== "string" ||
    typeof manifest.projectId !== "string" ||
    typeof manifest.createdAt !== "string" ||
    typeof manifest.checksumSha256 !== "string" ||
    !Array.isArray(manifest.sourceRecordIds) ||
    !manifest.sourceRecordIds.every((id) => typeof id === "string") ||
    !Array.isArray(manifest.parentSnapshotIds) ||
    !manifest.parentSnapshotIds.every((id) => typeof id === "string")
  ) return ["invalid_snapshot_manifest"];
  const errors = validateSnapshotManifest(manifest);
  if (typeof snapshot.jsonl !== "string" || snapshot.jsonl.length === 0) {
    return [...errors, "empty_snapshot_payload"];
  }
  if (Buffer.byteLength(snapshot.jsonl, "utf8") > MAX_ALLOWED_BYTES) {
    return [...errors, "snapshot_byte_limit_exceeded"];
  }
  if (containsCredentialMaterial(snapshot.jsonl)) errors.push("snapshot_credential_material_rejected");
  const checksum = createHash("sha256").update(snapshot.jsonl, "utf8").digest("hex");
  if (checksum !== manifest.checksumSha256) errors.push("snapshot_checksum_mismatch");

  const lines = snapshot.jsonl.endsWith("\n")
    ? snapshot.jsonl.slice(0, -1).split("\n")
    : snapshot.jsonl.split("\n");
  if (lines.length > MAX_ALLOWED_RECORDS) return [...errors, "snapshot_record_limit_exceeded"];
  const ids: string[] = [];
  for (const line of lines) {
    try {
      const record = JSON.parse(line) as SnapshotSourceRecord;
      if (!validRecord(record, manifest.tenantId, manifest.projectId)) {
        errors.push("snapshot_record_invalid_or_out_of_scope");
        continue;
      }
      if (canonicalRecord(record) !== line) errors.push(`snapshot_record_not_canonical:${record.id}`);
      ids.push(record.id);
    } catch {
      errors.push("snapshot_record_invalid_json");
    }
  }
  if (ids.length !== manifest.sourceRecordIds.length ||
      ids.some((id, index) => id !== manifest.sourceRecordIds[index])) {
    errors.push("snapshot_manifest_record_mismatch");
  }
  if (new Set(ids).size !== ids.length) errors.push("snapshot_duplicate_record_id");
  return [...new Set(errors)];
}
