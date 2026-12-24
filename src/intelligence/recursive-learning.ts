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
  minDisposableAgeDays = 30,
): CaretakerAction {
  if (PROTECTED_ARTIFACTS.has(artifact.kind)) return "retain";
  if (!Number.isFinite(Date.parse(artifact.createdAt))) return "quarantine";
  if (artifact.activeLeaseUntil) {
    const leaseExpiry = Date.parse(artifact.activeLeaseUntil);
    if (!Number.isFinite(leaseExpiry) || leaseExpiry > now.getTime()) return "retain";
  }
  if (artifact.uncertainValue) return "quarantine";
  if (artifact.duplicateOf || artifact.supersededBy) return "consolidate";
  if (artifact.kind === "intermediate_report") return "archive";
  if (
    (artifact.kind === "temporary_output" || artifact.kind === "cache") &&
    artifact.reproducible &&
    artifact.allowlistedForDeletion === true &&
    now.getTime() - Date.parse(artifact.createdAt) >= minDisposableAgeDays * 86400000 &&
    (!artifact.lastUsedAt ||
      (Number.isFinite(Date.parse(artifact.lastUsedAt)) &&
        now.getTime() - Date.parse(artifact.lastUsedAt) >= minDisposableAgeDays * 86400000))
  ) {
    return "delete";
  }
  if (artifact.kind === "derived_index" && artifact.reproducible) return "consolidate";
  return "retain";
}

export type DatasetSplit = "train" | "validation" | "test" | "benchmark";

export interface TrainingExample {
  id: string;
  tenantId: string;
  projectId: string;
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
  if (!example.id.trim() || !example.tenantId.trim() || !example.projectId.trim() || !example.sourceCaseId.trim()) errors.push("missing_identity_or_scope");
  if (example.provenance.length === 0) errors.push("missing_provenance");
  if (example.provenance.some((item) => !item.sourceId.trim() || !Number.isFinite(Date.parse(item.observedAt)))) {
    errors.push("invalid_provenance");
  }
  if (new Set(example.provenance.map((item) => item.sourceId)).size !== example.provenance.length) {
    errors.push("duplicate_provenance");
  }
  if (example.provenance.some((item) => item.kind === "inferred")) errors.push("inferred_provenance_not_trainable");
  if (new Set(example.derivedFromExampleIds).size !== example.derivedFromExampleIds.length) {
    errors.push("duplicate_parent_lineage");
  }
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
    const sourceScopeKey = `${example.tenantId}:${example.projectId}:${example.sourceCaseId}`;
    const previousSplit = sourceSplits.get(sourceScopeKey);
    if (previousSplit && previousSplit !== example.split) {
      errors.push(`source_case_split_leakage:${sourceScopeKey}`);
    } else {
      sourceSplits.set(sourceScopeKey, example.split);
    }
    for (const error of validateTrainingExample(example)) errors.push(`${example.id}:${error}`);
  }
  for (const example of examples) {
    for (const parentId of example.derivedFromExampleIds) {
      const parent = byId.get(parentId);
      if (!parent) {
        errors.push(`missing_parent_lineage:${example.id}:${parentId}`);
      } else {
        if (parent.split !== example.split) errors.push(`cross_split_lineage:${example.id}:${parentId}`);
        if (parent.tenantId !== example.tenantId || parent.projectId !== example.projectId) {
          errors.push(`cross_scope_lineage:${example.id}:${parentId}`);
        }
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


export type TrainingMethod =
  | "lora"
  | "qlora"
  | "supervised_fine_tuning"
  | "preference_optimization"
  | "distillation"
  | "continued_pretraining";

export type TrainingResourceClass = "local" | "free_tier" | "paid";
export type TrainingExperimentStatus =
  | "proposed"
  | "approved"
  | "queued"
  | "running"
  | "evaluating"
  | "promoted"
  | "rejected"
  | "cancelled"
  | "failed";

export interface TrainingExperiment {
  id: string;
  tenantId: string;
  projectId: string;
  datasetVersion: string;
  baseModelId: string;
  baseModelRevision: string;
  baseModelLicenseCleared: boolean;
  supportsWeightUpdates: boolean;
  method: TrainingMethod;
  resourceClass: TrainingResourceClass;
  optedIn: boolean;
  paidUsageApproved: boolean;
  maxCostUsd: number;
  maxDurationMinutes: number;
  maxComputeUnits: number;
  status: TrainingExperimentStatus;
  authorId: string;
}

export function validateTrainingExperiment(experiment: TrainingExperiment): string[] {
  const errors: string[] = [];
  if (!experiment.id.trim() || !experiment.tenantId.trim() || !experiment.projectId.trim()) {
    errors.push("missing_experiment_identity_or_scope");
  }
  if (!experiment.datasetVersion.trim() || !experiment.baseModelId.trim() || !experiment.baseModelRevision.trim()) {
    errors.push("missing_model_or_dataset_revision");
  }
  if (!experiment.baseModelLicenseCleared) errors.push("base_model_license_not_cleared");
  if (!experiment.supportsWeightUpdates) errors.push("base_model_does_not_support_weight_updates");
  if (!experiment.authorId.trim()) errors.push("missing_experiment_author");
  if (!experiment.optedIn) errors.push("training_not_opted_in");
  if (experiment.resourceClass === "paid" && !experiment.paidUsageApproved) {
    errors.push("paid_usage_requires_explicit_approval");
  }
  if (experiment.resourceClass !== "paid" && experiment.maxCostUsd !== 0) {
    errors.push("non_paid_experiment_must_have_zero_cost_ceiling");
  }
  if (!Number.isFinite(experiment.maxCostUsd) || experiment.maxCostUsd < 0) {
    errors.push("invalid_cost_ceiling");
  }
  if (!Number.isInteger(experiment.maxDurationMinutes) || experiment.maxDurationMinutes < 1) {
    errors.push("invalid_duration_ceiling");
  }
  if (!Number.isInteger(experiment.maxComputeUnits) || experiment.maxComputeUnits < 1) {
    errors.push("invalid_compute_ceiling");
  }
  return errors;
}

const EXPERIMENT_TRANSITIONS: Record<TrainingExperimentStatus, TrainingExperimentStatus[]> = {
  proposed: ["approved", "rejected", "cancelled"],
  approved: ["queued", "cancelled"],
  queued: ["running", "cancelled", "failed"],
  running: ["evaluating", "cancelled", "failed"],
  evaluating: ["promoted", "rejected", "failed"],
  promoted: [],
  rejected: [],
  cancelled: [],
  failed: [],
};

export function transitionTrainingExperiment(
  experiment: TrainingExperiment,
  next: TrainingExperimentStatus,
): TrainingExperiment | null {
  if (!EXPERIMENT_TRANSITIONS[experiment.status].includes(next)) return null;
  if (validateTrainingExperiment(experiment).length > 0 && next !== "rejected" && next !== "cancelled") {
    return null;
  }
  if (next === "promoted") return null;
  return { ...experiment, status: next };
}

export function promoteTrainingExperiment(
  experiment: TrainingExperiment,
  evaluation: CandidateEvaluation,
): TrainingExperiment | null {
  if (experiment.status !== "evaluating") return null;
  if (evaluation.candidateId !== experiment.id || evaluation.authorId !== experiment.authorId) return null;
  if (!canPromoteCandidate(evaluation)) return null;
  return { ...experiment, status: "promoted" };
}


export interface CaretakerPlanEntry {
  artifactId: string;
  action: CaretakerAction;
  reason: string;
  plannedAt: string;
  recoveryUntil?: string;
}

export interface CaretakerPolicy {
  minDisposableAgeDays: number;
  recoveryWindowDays: number;
}

export function buildCaretakerPlan(
  artifacts: CaretakerArtifact[],
  now: Date,
  policy: CaretakerPolicy = { minDisposableAgeDays: 30, recoveryWindowDays: 7 },
): CaretakerPlanEntry[] {
  if (!Number.isFinite(now.getTime())) throw new Error("invalid_planning_time");
  if (!Number.isInteger(policy.minDisposableAgeDays) || policy.minDisposableAgeDays < 1) {
    throw new Error("invalid_disposable_retention");
  }
  if (!Number.isInteger(policy.recoveryWindowDays) || policy.recoveryWindowDays < 1) {
    throw new Error("invalid_recovery_window");
  }
  const seen = new Set<string>();
  return artifacts.map((artifact) => {
    if (!artifact.id.trim() || seen.has(artifact.id)) throw new Error("duplicate_or_missing_artifact_id");
    seen.add(artifact.id);
    const action = planCaretakerAction(artifact, now, policy.minDisposableAgeDays);
    const reason =
      PROTECTED_ARTIFACTS.has(artifact.kind) ? "protected_artifact" :
      !Number.isFinite(Date.parse(artifact.createdAt)) ? "invalid_creation_time_quarantined" :
      artifact.activeLeaseUntil && (
        !Number.isFinite(Date.parse(artifact.activeLeaseUntil)) ||
        Date.parse(artifact.activeLeaseUntil) > now.getTime()
      ) ? "active_or_invalid_lease" :
      artifact.uncertainValue ? "uncertain_value_quarantined" :
      artifact.duplicateOf || artifact.supersededBy ? "duplicate_or_superseded" :
      action === "archive" ? "historical_report_archived" :
      action === "delete" ? "reproducible_allowlisted_disposable_past_retention" :
      action === "consolidate" ? "rebuildable_or_duplicate_derived_artifact" :
      "default_safe_retention";
    return {
      artifactId: artifact.id,
      action,
      reason,
      plannedAt: now.toISOString(),
      ...(action === "delete" ? {
        recoveryUntil: new Date(now.getTime() + policy.recoveryWindowDays * 86400000).toISOString(),
      } : {}),
    };
  });
}


export function validateInsightAgainstSnapshot(
  insight: SynthesizedInsight,
  snapshot: SnapshotManifest,
): string[] {
  const errors: string[] = [];
  if (validateSnapshotManifest(snapshot).length > 0) errors.push("invalid_snapshot_manifest");
  if (insight.tenantId !== snapshot.tenantId || insight.projectId !== snapshot.projectId) {
    errors.push("insight_snapshot_scope_mismatch");
  }
  if (insight.inputSnapshotId !== snapshot.snapshotId) errors.push("insight_snapshot_id_mismatch");
  const availableSources = new Set(snapshot.sourceRecordIds);
  for (const item of insight.evidence) {
    if (!availableSources.has(item.sourceId)) errors.push(`evidence_not_in_input_snapshot:${item.sourceId}`);
    if (!Number.isFinite(Date.parse(item.observedAt))) errors.push(`invalid_evidence_timestamp:${item.sourceId}`);
  }
  if (insight.priorInsightIds.includes(insight.id)) errors.push("insight_lineage_cycle");
  if (new Set(insight.priorInsightIds).size !== insight.priorInsightIds.length) {
    errors.push("duplicate_prior_insight_lineage");
  }
  return [...new Set(errors)];
}
