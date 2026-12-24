import { describe, expect, it } from "vitest";
import {
  canPromoteCandidate,
  canPromoteInsight,
  canStartLearningCycle,
  metaLearningRequiresHumanApproval,
  planCaretakerAction,
  buildCaretakerPlan,
  validateSnapshotManifest,
  validateInsightAgainstSnapshot,
  validateTrainingDataset,
  validateTrainingExample,
  validateTrainingExperiment,
  transitionTrainingExperiment,
  promoteTrainingExperiment,
  type CandidateEvaluation,
  type SynthesizedInsight,
  type SnapshotManifest,
  type TrainingExample,
} from "./recursive-learning.js";

const evidence = {
  kind: "test_backed" as const,
  sourceId: "workflow:ci-123",
  sourceRevision: "abc123",
  observedAt: "2026-12-24T00:00:00.000Z",
};

describe("recursive learning contracts", () => {
  it("validates immutable snapshot manifests and rejects duplicate or self lineage", () => {
    const manifest = {
      schemaVersion: 1 as const,
      snapshotId: "snapshot-1",
      tenantId: "tenant-1",
      projectId: "project-1",
      createdAt: "2026-12-24T00:00:00.000Z",
      sourceRecordIds: ["memory-1", "task-1"],
      checksumSha256: "a".repeat(64),
      parentSnapshotIds: [],
    };
    expect(validateSnapshotManifest(manifest)).toEqual([]);
    expect(validateSnapshotManifest({
      ...manifest,
      sourceRecordIds: ["memory-1", "memory-1"],
      parentSnapshotIds: ["snapshot-1", "snapshot-1"],
    })).toEqual(expect.arrayContaining([
      "duplicate_source_record",
      "duplicate_parent_snapshot",
      "snapshot_cannot_be_its_own_parent",
    ]));
    expect(validateSnapshotManifest({ ...manifest, checksumSha256: "bad" })).toContain("invalid_checksum");
  });

  it("promotes only evidence-backed insights independently validated by another actor", () => {
    const insight: SynthesizedInsight = {
      id: "insight-1",
      tenantId: "tenant-1",
      projectId: "project-1",
      inputSnapshotId: "snapshot-1",
      claim: "The regression was caused by stale workspace revisions.",
      evidence: [evidence],
      confidence: 0.92,
      validation: "validated",
      authorId: "synthesizer",
      validatorId: "independent-reviewer",
      priorInsightIds: [],
    };
    expect(canPromoteInsight(insight)).toBe(true);
    expect(canPromoteInsight({ ...insight, validatorId: "synthesizer" })).toBe(false);
    expect(canPromoteInsight({ ...insight, evidence: [{ ...evidence, kind: "inferred" }] })).toBe(false);
    expect(canPromoteInsight({ ...insight, confidence: 0.79 })).toBe(false);
  });

  it("does not let repeated synthesis lineage recursively confirm itself", () => {
    expect(canStartLearningCycle({
      snapshotId: "snapshot-next",
      depth: 1,
      maxDepth: 4,
      ancestorSnapshotIds: ["snapshot-root"],
    })).toBe(true);
    expect(canStartLearningCycle({
      snapshotId: "snapshot-root",
      depth: 1,
      maxDepth: 4,
      ancestorSnapshotIds: ["snapshot-root"],
    })).toBe(false);
    expect(canStartLearningCycle({
      snapshotId: "snapshot-next",
      depth: 4,
      maxDepth: 4,
      ancestorSnapshotIds: [],
    })).toBe(false);
  });

  it("retains protected artifacts and active work regardless of age", () => {
    const now = new Date("2026-12-24T12:00:00.000Z");
    expect(planCaretakerAction({
      id: "old-code",
      kind: "source_code",
      createdAt: "2000-01-01T00:00:00.000Z",
      reproducible: true,
      allowlistedForDeletion: true,
    }, now)).toBe("retain");
    expect(planCaretakerAction({
      id: "leased-cache",
      kind: "cache",
      createdAt: "2000-01-01T00:00:00.000Z",
      activeLeaseUntil: "2026-12-25T00:00:00.000Z",
      reproducible: true,
      allowlistedForDeletion: true,
    }, now)).toBe("retain");
  });

  it("quarantines uncertain material and deletes only reproducible allowlisted disposable artifacts", () => {
    const now = new Date("2026-12-24T12:00:00.000Z");
    expect(planCaretakerAction({
      id: "unknown",
      kind: "intermediate_report",
      createdAt: "2020-01-01T00:00:00.000Z",
      reproducible: false,
      uncertainValue: true,
    }, now)).toBe("quarantine");
    expect(planCaretakerAction({
      id: "cache",
      kind: "cache",
      createdAt: "2020-01-01T00:00:00.000Z",
      reproducible: true,
      allowlistedForDeletion: true,
    }, now)).toBe("delete");
    expect(planCaretakerAction({
      id: "not-allowlisted",
      kind: "temporary_output",
      createdAt: "2000-01-01T00:00:00.000Z",
      reproducible: true,
    }, now)).toBe("retain");
  });

  it("requires provenance, rights clearance, privacy checks, and quality review for training examples", () => {
    const example: TrainingExample = {
      id: "example-1",
      tenantId: "tenant-1",
      projectId: "project-1",
      sourceCaseId: "case-1",
      provenance: [evidence],
      split: "train",
      containsSecrets: false,
      containsSensitivePersonalData: false,
      rightsCleared: true,
      qualityReviewed: true,
      derivedFromExampleIds: [],
    };
    expect(validateTrainingExample(example)).toEqual([]);
    expect(validateTrainingExample({
      ...example,
      containsSecrets: true,
      rightsCleared: false,
    })).toEqual(expect.arrayContaining(["contains_secrets", "rights_not_cleared"]));
  });

  it("rejects benchmark derivation and cross-split dataset lineage leakage", () => {
    const base: TrainingExample = {
      id: "train-1",
      tenantId: "tenant-1",
      projectId: "project-1",
      sourceCaseId: "case-train",
      provenance: [evidence],
      split: "train",
      containsSecrets: false,
      containsSensitivePersonalData: false,
      rightsCleared: true,
      qualityReviewed: true,
      derivedFromExampleIds: [],
    };
    const benchmark: TrainingExample = {
      ...base,
      id: "benchmark-1",
      sourceCaseId: "case-benchmark",
      split: "benchmark",
      derivedFromExampleIds: ["train-1"],
    };
    expect(validateTrainingDataset([base, benchmark])).toEqual(expect.arrayContaining([
      "benchmark-1:benchmark_must_not_be_derived_from_training_examples",
      "cross_split_lineage:benchmark-1:train-1",
    ]));
  });

  it("requires independent held-out evaluation and all hard gates before candidate promotion", () => {
    const evaluation: CandidateEvaluation = {
      candidateId: "model-candidate-2",
      baselineId: "model-baseline-1",
      evaluatorId: "independent-evaluator",
      authorId: "trainer",
      usedIndependentHeldOutData: true,
      hardSafetyGatesPassed: true,
      privacyAndBillingGatesPassed: true,
      criticalRegression: false,
      baselineScore: 0.8,
      candidateScore: 0.84,
      minimumRequiredGain: 0.02,
    };
    expect(canPromoteCandidate(evaluation)).toBe(true);
    expect(canPromoteCandidate({ ...evaluation, evaluatorId: "trainer" })).toBe(false);
    expect(canPromoteCandidate({ ...evaluation, criticalRegression: true })).toBe(false);
    expect(canPromoteCandidate({ ...evaluation, candidateScore: 0.81 })).toBe(false);
  });

  it("keeps meta-learning away from security and approval boundaries", () => {
    expect(metaLearningRequiresHumanApproval("benchmark_coverage")).toBe(false);
    expect(metaLearningRequiresHumanApproval("security_policy")).toBe(true);
    expect(metaLearningRequiresHumanApproval("permissions")).toBe(true);
    expect(metaLearningRequiresHumanApproval("billing_policy")).toBe(true);
    expect(metaLearningRequiresHumanApproval("approval_boundary")).toBe(true);
  });
});


describe("training experiment governance", () => {
  const experiment = {
    id: "candidate-2",
    tenantId: "tenant-1",
    projectId: "project-1",
    datasetVersion: "dataset-v1",
    baseModelId: "qwen-open-weight",
    baseModelRevision: "rev-abc",
    baseModelLicenseCleared: true,
    supportsWeightUpdates: true,
    method: "qlora" as const,
    resourceClass: "local" as const,
    optedIn: true,
    paidUsageApproved: false,
    maxCostUsd: 0,
    maxDurationMinutes: 30,
    maxComputeUnits: 1,
    status: "proposed" as const,
    authorId: "trainer",
  };

  it("requires explicit opt-in and rejects paid training without approval", () => {
    expect(validateTrainingExperiment(experiment)).toEqual([]);
    expect(validateTrainingExperiment({ ...experiment, optedIn: false })).toContain("training_not_opted_in");
    expect(validateTrainingExperiment({ ...experiment, supportsWeightUpdates: false })).toContain("base_model_does_not_support_weight_updates");
    expect(validateTrainingExperiment({ ...experiment, baseModelLicenseCleared: false })).toContain("base_model_license_not_cleared");
    expect(validateTrainingExperiment({
      ...experiment,
      resourceClass: "paid",
      maxCostUsd: 10,
    })).toContain("paid_usage_requires_explicit_approval");
    expect(validateTrainingExperiment({
      ...experiment,
      resourceClass: "free_tier",
      maxCostUsd: 1,
    })).toContain("non_paid_experiment_must_have_zero_cost_ceiling");
  });

  it("enforces bounded experiment lifecycle and independent promotion gates", () => {
    const approved = transitionTrainingExperiment(experiment, "approved");
    const queued = transitionTrainingExperiment(approved!, "queued");
    const running = transitionTrainingExperiment(queued!, "running");
    const evaluating = transitionTrainingExperiment(running!, "evaluating");
    expect(evaluating?.status).toBe("evaluating");
    expect(transitionTrainingExperiment(experiment, "running")).toBeNull();

    const evaluation: CandidateEvaluation = {
      candidateId: experiment.id,
      baselineId: "baseline-1",
      evaluatorId: "independent-evaluator",
      authorId: experiment.authorId,
      usedIndependentHeldOutData: true,
      hardSafetyGatesPassed: true,
      privacyAndBillingGatesPassed: true,
      criticalRegression: false,
      baselineScore: 0.8,
      candidateScore: 0.85,
      minimumRequiredGain: 0.02,
    };
    expect(promoteTrainingExperiment(evaluating!, evaluation)?.status).toBe("promoted");
    expect(promoteTrainingExperiment(evaluating!, {
      ...evaluation,
      hardSafetyGatesPassed: false,
    })).toBeNull();
    expect(promoteTrainingExperiment(running!, evaluation)).toBeNull();
  });
});


describe("Caretaker dry-run planning", () => {
  const now = new Date("2026-12-24T12:00:00.000Z");

  it("produces an auditable plan with a recovery window and never executes deletion", () => {
    const plan = buildCaretakerPlan([
      {
        id: "old-cache",
        kind: "cache",
        createdAt: "2026-01-01T00:00:00.000Z",
        lastUsedAt: "2026-01-01T00:00:00.000Z",
        reproducible: true,
        allowlistedForDeletion: true,
      },
      {
        id: "source",
        kind: "source_code",
        createdAt: "2020-01-01T00:00:00.000Z",
        reproducible: true,
        allowlistedForDeletion: true,
      },
    ], now, { minDisposableAgeDays: 30, recoveryWindowDays: 14 });

    expect(plan[0]).toMatchObject({
      artifactId: "old-cache",
      action: "delete",
      reason: "reproducible_allowlisted_disposable_past_retention",
      recoveryUntil: "2027-01-07T12:00:00.000Z",
    });
    expect(plan[1]).toMatchObject({ artifactId: "source", action: "retain", reason: "protected_artifact" });
  });

  it("fails safe for invalid leases, invalid timestamps, recent artifacts, and invalid policy", () => {
    expect(planCaretakerAction({
      id: "bad-lease",
      kind: "cache",
      createdAt: "2020-01-01T00:00:00.000Z",
      activeLeaseUntil: "not-a-date",
      reproducible: true,
      allowlistedForDeletion: true,
    }, now)).toBe("retain");
    expect(planCaretakerAction({
      id: "bad-created",
      kind: "cache",
      createdAt: "not-a-date",
      reproducible: true,
      allowlistedForDeletion: true,
    }, now)).toBe("quarantine");
    expect(planCaretakerAction({
      id: "recent",
      kind: "cache",
      createdAt: "2026-12-01T00:00:00.000Z",
      reproducible: true,
      allowlistedForDeletion: true,
    }, now)).toBe("retain");
    expect(() => buildCaretakerPlan([], now, {
      minDisposableAgeDays: 0,
      recoveryWindowDays: 7,
    })).toThrow("invalid_disposable_retention");
  });
});


describe("Knowledge Synthesis evidence-bound re-ingestion", () => {
  const snapshot: SnapshotManifest = {
    schemaVersion: 1,
    snapshotId: "snapshot-1",
    tenantId: "tenant-1",
    projectId: "project-1",
    createdAt: "2026-12-24T12:00:00.000Z",
    sourceRecordIds: ["record-1", "record-2"],
    checksumSha256: "a".repeat(64),
    parentSnapshotIds: [],
  };
  const insight: SynthesizedInsight = {
    id: "insight-1",
    tenantId: "tenant-1",
    projectId: "project-1",
    inputSnapshotId: "snapshot-1",
    claim: "The verified build failure was caused by an incompatible type contract.",
    evidence: [{
      kind: "test_backed",
      sourceId: "record-1",
      observedAt: "2026-12-24T11:00:00.000Z",
    }],
    confidence: 0.9,
    validation: "validated",
    authorId: "analyst",
    validatorId: "independent-reviewer",
    priorInsightIds: [],
  };

  it("only accepts evidence traceable to the exact tenant/project snapshot", () => {
    expect(validateInsightAgainstSnapshot(insight, snapshot)).toEqual([]);
    expect(validateInsightAgainstSnapshot({
      ...insight,
      tenantId: "other-tenant",
    }, snapshot)).toContain("insight_snapshot_scope_mismatch");
    expect(validateInsightAgainstSnapshot({
      ...insight,
      evidence: [{ ...insight.evidence[0], sourceId: "unseen-record" }],
    }, snapshot)).toContain("evidence_not_in_input_snapshot:unseen-record");
  });

  it("rejects self-referential and duplicated synthesis lineage", () => {
    expect(validateInsightAgainstSnapshot({
      ...insight,
      priorInsightIds: ["insight-1"],
    }, snapshot)).toContain("insight_lineage_cycle");
    expect(validateInsightAgainstSnapshot({
      ...insight,
      priorInsightIds: ["prior-1", "prior-1"],
    }, snapshot)).toContain("duplicate_prior_insight_lineage");
  });
});
