import {
  validateKnowledgeSnapshot,
  type KnowledgeSnapshot,
} from "./knowledge-snapshot.js";
import {
  validateInsightAgainstSnapshot,
  type EvidenceKind,
  type SynthesizedInsight,
} from "./recursive-learning.js";

export interface KnowledgeAnalysisLimits {
  timeoutMs: number;
  maxInsights: number;
  maxEvidencePerInsight: number;
  maxPriorInsights: number;
  maxClaimCharacters: number;
  maxOutputBytes: number;
}

export interface KnowledgeSnapshotAnalyzer {
  analyzerId: string;
  analyze(input: {
    snapshot: Readonly<KnowledgeSnapshot>;
    signal: AbortSignal;
    limits: Readonly<KnowledgeAnalysisLimits>;
  }): Promise<unknown>;
}

export interface KnowledgeAnalysisResult {
  status: "completed" | "timed_out" | "failed" | "rejected";
  proposals: SynthesizedInsight[];
  errors: string[];
  durationMs: number;
}

const DEFAULT_LIMITS: KnowledgeAnalysisLimits = {
  timeoutMs: 30_000,
  maxInsights: 20,
  maxEvidencePerInsight: 20,
  maxPriorInsights: 50,
  maxClaimCharacters: 8_000,
  maxOutputBytes: 512 * 1024,
};

const MAX_LIMITS: KnowledgeAnalysisLimits = {
  timeoutMs: 120_000,
  maxInsights: 100,
  maxEvidencePerInsight: 100,
  maxPriorInsights: 500,
  maxClaimCharacters: 16_000,
  maxOutputBytes: 2 * 1024 * 1024,
};

const EVIDENCE_KINDS = new Set<EvidenceKind>([
  "explicit_user", "source_backed", "execution_backed", "test_backed", "external", "inferred",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

function resolveLimits(overrides: Partial<KnowledgeAnalysisLimits> = {}): KnowledgeAnalysisLimits {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  for (const key of Object.keys(limits) as (keyof KnowledgeAnalysisLimits)[]) {
    if (!Number.isInteger(limits[key]) || limits[key] < 1 || limits[key] > MAX_LIMITS[key]) {
      throw new RangeError(`knowledge_analysis_limit_out_of_range:${key}`);
    }
  }
  return limits;
}

function validEvidence(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return typeof value.kind === "string" && EVIDENCE_KINDS.has(value.kind as EvidenceKind) &&
    typeof value.sourceId === "string" && value.sourceId.trim().length > 0 &&
    typeof value.observedAt === "string" && Number.isFinite(Date.parse(value.observedAt)) &&
    (value.sourceRevision === undefined || typeof value.sourceRevision === "string");
}

function validProposal(
  value: unknown,
  analyzerId: string,
  snapshot: KnowledgeSnapshot,
  limits: KnowledgeAnalysisLimits,
): value is SynthesizedInsight {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" || !value.id.trim() ||
    typeof value.tenantId !== "string" || typeof value.projectId !== "string" ||
    typeof value.inputSnapshotId !== "string" ||
    typeof value.claim !== "string" || !value.claim.trim() ||
    value.claim.length > limits.maxClaimCharacters ||
    typeof value.authorId !== "string" || value.authorId !== analyzerId ||
    value.validation !== "proposed" ||
    typeof value.confidence !== "number" || !Number.isFinite(value.confidence) ||
    value.confidence < 0 || value.confidence > 1 ||
    !Array.isArray(value.evidence) || value.evidence.length === 0 ||
    value.evidence.length > limits.maxEvidencePerInsight ||
    !value.evidence.every(validEvidence) ||
    !Array.isArray(value.priorInsightIds) ||
    value.priorInsightIds.length > limits.maxPriorInsights ||
    !value.priorInsightIds.every((id) => typeof id === "string" && id.trim())
  ) return false;
  const snapshotTime = Date.parse(snapshot.manifest.createdAt);
  if (value.evidence.some((item) => Date.parse(item.observedAt) > snapshotTime)) return false;
  return validateInsightAgainstSnapshot(value as unknown as SynthesizedInsight, snapshot.manifest).length === 0;
}

/**
 * Runs an untrusted analyzer through a bounded adapter contract. The adapter must
 * honor AbortSignal and enforce its own process/resource isolation. Results remain
 * proposals; independent validation and explicit ingestion are separate steps.
 */
export async function runKnowledgeSynthesisAnalysis(
  snapshot: KnowledgeSnapshot,
  analyzer: KnowledgeSnapshotAnalyzer,
  overrides: Partial<KnowledgeAnalysisLimits> = {},
): Promise<KnowledgeAnalysisResult> {
  const startedAt = Date.now();
  const limits = resolveLimits(overrides);
  const finish = (
    status: KnowledgeAnalysisResult["status"],
    proposals: SynthesizedInsight[],
    errors: string[],
  ): KnowledgeAnalysisResult => ({
    status,
    proposals,
    errors,
    durationMs: Math.max(0, Date.now() - startedAt),
  });

  const snapshotErrors = validateKnowledgeSnapshot(snapshot);
  if (snapshotErrors.length > 0) return finish("rejected", [], snapshotErrors);
  if (!analyzer || typeof analyzer.analyzerId !== "string" || !analyzer.analyzerId.trim() ||
      typeof analyzer.analyze !== "function") {
    return finish("rejected", [], ["invalid_analyzer_identity_or_adapter"]);
  }

  const immutableSnapshot = deepFreeze({
    manifest: {
      ...snapshot.manifest,
      sourceRecordIds: [...snapshot.manifest.sourceRecordIds],
      parentSnapshotIds: [...snapshot.manifest.parentSnapshotIds],
    },
    jsonl: snapshot.jsonl,
  });
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error("knowledge_analysis_timeout"));
        reject(new Error("knowledge_analysis_timeout"));
      }, limits.timeoutMs);
    });
    const output = await Promise.race([
      analyzer.analyze({
        snapshot: immutableSnapshot,
        signal: controller.signal,
        limits: Object.freeze({ ...limits }),
      }),
      timeoutPromise,
    ]);
    if (!Array.isArray(output)) return finish("rejected", [], ["analyzer_output_must_be_array"]);
    let serialized: string;
    try {
      serialized = JSON.stringify(output);
    } catch {
      return finish("rejected", [], ["analyzer_output_not_serializable"]);
    }
    if (Buffer.byteLength(serialized, "utf8") > limits.maxOutputBytes) {
      return finish("rejected", [], ["analyzer_output_limit_exceeded"]);
    }
    if (output.length > limits.maxInsights) {
      return finish("rejected", [], ["analyzer_insight_count_exceeded"]);
    }

    const proposals: SynthesizedInsight[] = [];
    const seenIds = new Set<string>();
    const errors: string[] = [];
    for (const item of output) {
      if (!validProposal(item, analyzer.analyzerId, immutableSnapshot, limits)) {
        errors.push("invalid_or_out_of_scope_insight_rejected");
        continue;
      }
      if (seenIds.has(item.id)) {
        errors.push(`duplicate_insight_id_rejected:${item.id}`);
        continue;
      }
      seenIds.add(item.id);
      proposals.push(item);
    }
    return finish("completed", proposals, errors);
  } catch (error) {
    if (timedOut) return finish("timed_out", [], ["knowledge_analysis_timeout"]);
    return finish("failed", [], [error instanceof Error ? error.message : "knowledge_analysis_failed"]);
  } finally {
    if (timeout) clearTimeout(timeout);
    if (!controller.signal.aborted) controller.abort();
  }
}
