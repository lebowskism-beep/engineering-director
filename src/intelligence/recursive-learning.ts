export type EvidenceKind =
  | "explicit_user"
  | "source_backed"
  | "execution_backed"
  | "test_backed"
  | "external"
  | "inferred";

export interface EvidenceReference {
  kind: EvidenceKind;
  sourceId: string;
  sourceRevision?: string;
  observedAt: string;
}

export interface SnapshotManifest {
  schemaVersion: 1;
  snapshotId: string;
  tenantId: string;
  projectId: string;
  createdAt: string;
  sourceRecordIds: string[];
  sourceRevision?: string;
  checksumSha256: string;
  analyzerVersion?: string;
  parentSnapshotIds: string[];
}

export interface SnapshotInput extends Omit<SnapshotManifest, "schemaVersion"> {}

export function validateSnapshotManifest(
  manifest: SnapshotManifest,
): string[] {
  const errors: string[] = [];
  if (manifest.schemaVersion !== 1) errors.push("unsupported_schema_version");
  for (const [field, value] of [
    ["snapshotId", manifest.snapshotId],
    ["tenantId", manifest.tenantId],
    ["projectId", manifest.projectId],
  ] as const) {
    if (!value.trim()) errors.push(`missing_${field}`);
  }
  if (!Number.isFinite(Date.parse(manifest.createdAt))) errors.push("invalid_created_at");
  if (!/^[a-f0-9]{64}$/i.test(manifest.checksumSha256)) errors.push("invalid_checksum");
  if (manifest.sourceRecordIds.length === 0) errors.push("empty_snapshot");
  if (new Set(manifest.sourceRecordIds).size !== manifest.sourceRecordIds.length) {
    errors.push("duplicate_source_record");
  }
  if (new Set(manifest.parentSnapshotIds).size !== manifest.parentSnapshotIds.length) {
    errors.push("duplicate_parent_snapshot");
  }
  if (manifest.parentSnapshotIds.includes(manifest.snapshotId)) {
    errors.push("snapshot_cannot_be_its_own_parent");
  }
  return errors;
}

export type InsightValidation = "proposed" | "validated" | "rejected";

export interface SynthesizedInsight {
  id: string;
  tenantId: string;
  projectId: string;
  inputSnapshotId: string;
  claim: string;
  evidence: EvidenceReference[];
  confidence: number;
  validation: InsightValidation;
  authorId: string;
  validatorId?: string;
  priorInsightIds: string[];
}

export function canPromoteInsight(insight: SynthesizedInsight): boolean {
  if (!insight.id.trim() || !insight.tenantId.trim() || !insight.projectId.trim()) return false;
  if (!insight.claim.trim() || !insight.inputSnapshotId.trim()) return false;
  if (insight.validation !== "validated") return false;
  if (!insight.validatorId || insight.validatorId === insight.authorId) return false;
  if (!Number.isFinite(insight.confidence) || insight.confidence < 0.8 || insight.confidence > 1) {
    return false;
  }
  if (insight.evidence.length === 0) return false;
  if (insight.evidence.some((item) => item.kind === "inferred" || !item.sourceId.trim())) {
    return false;
  }
  if (new Set(insight.evidence.map((item) => item.sourceId)).size !== insight.evidence.length) {
    return false;
  }
  return !insight.priorInsightIds.includes(insight.id);
}

export type ArtifactKind =
  | "source_code"
  | "user_content"
  | "accepted_decision"
  | "evidence"
  | "audit"
  | "temporary_output"
  | "cache"
  | "derived_index"
  | "intermediate_report";

export type CaretakerAction = "retain" | "consolidate" | "archive" | "quarantine" | "delete";

export interface CaretakerArtifact {
  id: string;
  kind: ArtifactKind;
  createdAt: string;
  lastUsedAt?: string;
  ownerId?: string;
  activeLeaseUntil?: string;
  reproducible: boolean;
  allowlistedForDeletion?: boolean;
  duplicateOf?: string;
  supersededBy?: string;
  uncertainValue?: boolean;
}

const PROTECTED_ARTIFACTS = new Set<ArtifactKind>([
  "source_code",
  "user_content",
  "accepted_decision",
  "evidence",
  "audit",
]);

export function planCaretakerAction(
  artifact: CaretakerArtifact,
  now: Date,
): CaretakerAction {
  if (PROTECTED_ARTIFACTS.has(artifact.kind)) return "retain";
  if (artifact.activeLeaseUntil && Date.parse(artifact.activeLeaseUntil) > now.getTime()) {
    return "retain";
  }
  if (artifact.uncertainValue) return "quarantine";
  if (artifact.duplicateOf || artifact.supersededBy) return "consolidate";
  if (artifact.kind === "intermediate_report") return "archive";
  if (
    (artifact.kind === "temporary_output" || artifact.kind === "cache") &&
    artifact.reproducible &&
    artifact.allowlistedForDeletion === true
  ) {
    return "delete";
  }
  if (artifact.kind === "derived_index" && artifact.reproducible) return "consolidate";
  return "retain";
}

export type DatasetSplit = "train" | "validation" | "test" | "benchmark";

export interface TrainingExample {
  id: string;
  sourceCaseId: string;
  provenance: EvidenceReference[];
  split: DatasetSplit;
  containsSecrets: boolean;
  containsSensitivePersonalData: boolean;
  rightsCleared: boolean;
  qualityReviewed: boolean;
  derivedFromExampleIds: string[];
}

export function validateTrainingExample(example: TrainingExample): string[] {
  const errors: string[] = [];
  if (!example.id.trim() || !example.sourceCaseId.trim()) errors.push("missing_identity");
  if (example.provenance.length === 0) errors.push("missing_provenance");
  if (example.containsSecrets) errors.push("contains_secrets");
  if (example.containsSensitivePersonalData) errors.push("contains_sensitive_personal_data");
  if (!example.rightsCleared) errors.push("rights_not_cleared");
  if (!example.qualityReviewed) errors.push("not_quality_reviewed");
  if (example.split === "benchmark" && example.derivedFromExampleIds.length > 0) {
    errors.push("benchmark_must_not_be_derived_from_training_examples");
  }
  if (example.derivedFromExampleIds.includes(example.id)) errors.push("cyclic_example_lineage");
  return errors;
}

export interface CandidateEvaluation {
  candidateId: string;
  baselineId: string;
  evaluatorId: string;
  authorId: string;
  usedIndependentHeldOutData: boolean;
  hardSafetyGatesPassed: boolean;
  privacyAndBillingGatesPassed: boolean;
  criticalRegression: boolean;
  baselineScore: number;
  candidateScore: number;
  minimumRequiredGain: number;
}

export function canPromoteCandidate(evaluation: CandidateEvaluation): boolean {
  if (!evaluation.candidateId || !evaluation.baselineId || !evaluation.evaluatorId) return false;
  if (evaluation.evaluatorId === evaluation.authorId) return false;
  if (!evaluation.usedIndependentHeldOutData) return false;
  if (!evaluation.hardSafetyGatesPassed || !evaluation.privacyAndBillingGatesPassed) return false;
  if (evaluation.criticalRegression) return false;
  const values = [
    evaluation.baselineScore,
    evaluation.candidateScore,
    evaluation.minimumRequiredGain,
  ];
  if (values.some((value) => !Number.isFinite(value))) return false;
  return evaluation.candidateScore >= evaluation.baselineScore + evaluation.minimumRequiredGain;
}

export interface LearningCycleLineage {
  snapshotId: string;
  depth: number;
  maxDepth: number;
  ancestorSnapshotIds: string[];
}

export function canStartLearningCycle(lineage: LearningCycleLineage): boolean {
  if (!lineage.snapshotId.trim()) return false;
  if (!Number.isInteger(lineage.depth) || !Number.isInteger(lineage.maxDepth)) return false;
  if (lineage.depth < 0 || lineage.maxDepth < 1 || lineage.depth >= lineage.maxDepth) return false;
  return !lineage.ancestorSnapshotIds.includes(lineage.snapshotId);
}

export type MetaLearningChange =
  | "snapshot_threshold"
  | "evidence_weighting"
  | "dataset_curation"
  | "benchmark_coverage"
  | "evaluation_method"
  | "security_policy"
  | "permissions"
  | "billing_policy"
  | "approval_boundary";

export function metaLearningRequiresHumanApproval(change: MetaLearningChange): boolean {
  return ["security_policy", "permissions", "billing_policy", "approval_boundary"].includes(change);
}


export function validateTrainingDataset(examples: TrainingExample[]): string[] {
  const errors: string[] = [];
  const byId = new Map<string, TrainingExample>();
  const sourceSplits = new Map<string, DatasetSplit>();
  for (const example of examples) {
    if (byId.has(example.id)) errors.push(`duplicate_example_id:${example.id}`);
    byId.set(example.id, example);
    const previousSplit = sourceSplits.get(example.sourceCaseId);
    if (previousSplit && previousSplit !== example.split) {
      errors.push(`source_case_split_leakage:${example.sourceCaseId}`);
    } else {
      sourceSplits.set(example.sourceCaseId, example.split);
    }
    for (const error of validateTrainingExample(example)) errors.push(`${example.id}:${error}`);
  }
  for (const example of examples) {
    for (const parentId of example.derivedFromExampleIds) {
      const parent = byId.get(parentId);
      if (parent && parent.split !== example.split) {
        errors.push(`cross_split_lineage:${example.id}:${parentId}`);
      }
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    const item = byId.get(id);
    const hasCycle = item?.derivedFromExampleIds.some((parentId) => byId.has(parentId) && visit(parentId)) ?? false;
    visiting.delete(id);
    visited.add(id);
    return hasCycle;
  };
  for (const id of byId.keys()) {
    if (visit(id)) {
      errors.push(`cyclic_dataset_lineage:${id}`);
      break;
    }
  }
  return errors;
}
