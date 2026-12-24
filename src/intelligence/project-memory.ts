export type MemoryKind =
  | "project_fact"
  | "architecture_decision"
  | "convention"
  | "operational_knowledge"
  | "work_history"
  | "user_constraint"
  | "hypothesis";

export type MemoryEvidenceKind =
  | "explicit_user"
  | "source_backed"
  | "execution_backed"
  | "test_backed"
  | "external"
  | "inferred";

export type MemorySensitivity = "public" | "project_confidential" | "sensitive";
export type MemoryStatus = "active" | "superseded" | "archived" | "rejected";

export interface ProjectMemoryRecord {
  id: string;
  tenantId: string;
  projectId: string;
  kind: MemoryKind;
  content: string;
  evidenceKind: MemoryEvidenceKind;
  sourceId: string;
  sourceRevision?: string;
  observedAt: string;
  sensitivity: MemorySensitivity;
  status: MemoryStatus;
  tokenEstimate: number;
  supersedesRecordId?: string;
}

const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:postgres|postgresql|mysql):\/\/[^\s]+/i,
  /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token)\s*[:=]\s*[^\s]{8,}/i,
];

export function containsCredentialMaterial(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(value));
}

export function validateProjectMemoryRecord(record: ProjectMemoryRecord): string[] {
  const errors: string[] = [];
  if (!record.id.trim() || !record.tenantId.trim() || !record.projectId.trim()) {
    errors.push("missing_identity_or_scope");
  }
  if (!record.content.trim() || !record.sourceId.trim()) errors.push("missing_content_or_provenance");
  if (!Number.isFinite(Date.parse(record.observedAt))) errors.push("invalid_observed_at");
  if (!Number.isInteger(record.tokenEstimate) || record.tokenEstimate < 0) {
    errors.push("invalid_token_estimate");
  }
  if (containsCredentialMaterial(record.content)) errors.push("credential_material_rejected");
  if (record.kind === "user_constraint" && record.evidenceKind !== "explicit_user") {
    errors.push("user_constraint_requires_explicit_evidence");
  }
  if (record.evidenceKind === "inferred" && record.sensitivity === "sensitive") {
    errors.push("sensitive_inference_rejected");
  }
  if (record.kind === "hypothesis" && record.evidenceKind !== "inferred") {
    errors.push("hypothesis_must_be_labeled_inferred");
  }
  return errors;
}

export interface MemoryRetrievalScope {
  tenantId: string;
  projectId: string;
  allowedSensitivity: MemorySensitivity[];
  includeArchived?: boolean;
}

export function retrieveProjectMemory(
  records: ProjectMemoryRecord[],
  scope: MemoryRetrievalScope,
): ProjectMemoryRecord[] {
  return records.filter((record) =>
    record.tenantId === scope.tenantId &&
    record.projectId === scope.projectId &&
    scope.allowedSensitivity.includes(record.sensitivity) &&
    (record.status === "active" || (scope.includeArchived === true && record.status === "archived")) &&
    validateProjectMemoryRecord(record).length === 0
  );
}

export function isMemoryStale(
  record: ProjectMemoryRecord,
  currentSourceRevision?: string,
): boolean {
  if (!record.sourceRevision || !currentSourceRevision) return false;
  if (record.sourceRevision === currentSourceRevision) return false;
  return record.evidenceKind === "source_backed" || record.evidenceKind === "test_backed";
}

export function canOverrideMemory(
  candidate: ProjectMemoryRecord,
  existing: ProjectMemoryRecord,
): boolean {
  if (candidate.tenantId !== existing.tenantId || candidate.projectId !== existing.projectId) return false;
  if (existing.evidenceKind === "explicit_user" && candidate.evidenceKind !== "explicit_user") return false;
  if (existing.evidenceKind !== "inferred" && candidate.evidenceKind === "inferred") return false;
  if (candidate.evidenceKind === "inferred" && candidate.kind === "user_constraint") return false;
  return true;
}

export interface MemoryContextItem {
  record: ProjectMemoryRecord;
  relevance: number;
}

export type MemoryContextScope = Pick<
  MemoryRetrievalScope,
  "tenantId" | "projectId" | "allowedSensitivity"
>;

export function assembleMemoryContext(
  items: MemoryContextItem[],
  tokenBudget: number,
  scope: MemoryContextScope,
): ProjectMemoryRecord[] {
  if (
    !Number.isInteger(tokenBudget) ||
    tokenBudget <= 0 ||
    !scope.tenantId.trim() ||
    !scope.projectId.trim() ||
    scope.allowedSensitivity.length === 0
  ) return [];
  const ordered = [...items]
    .filter((item) =>
      Number.isFinite(item.relevance) &&
      item.relevance > 0 &&
      item.record.tenantId === scope.tenantId &&
      item.record.projectId === scope.projectId &&
      scope.allowedSensitivity.includes(item.record.sensitivity) &&
      item.record.status === "active" &&
      validateProjectMemoryRecord(item.record).length === 0
    )
    .sort((a, b) =>
      b.relevance - a.relevance ||
      Date.parse(b.record.observedAt) - Date.parse(a.record.observedAt) ||
      a.record.id.localeCompare(b.record.id)
    );
  const selected: ProjectMemoryRecord[] = [];
  let used = 0;
  for (const item of ordered) {
    if (used + item.record.tokenEstimate > tokenBudget) continue;
    selected.push(item.record);
    used += item.record.tokenEstimate;
  }
  return selected;
}
