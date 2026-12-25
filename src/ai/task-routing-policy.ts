import { createHash } from "node:crypto";

export type EngineeringTaskType =
  | "plan-architect"
  | "implement"
  | "debug"
  | "review-adversarial"
  | "test-write"
  | "summarize-compact"
  | "classify-route";
export type TaskDifficulty = "trivial" | "standard" | "hard";
export type TaskBlastRadius = "reversible" | "side-effecting";
export type TaskDataClass = "public-synthetic" | "private-code" | "sensitive";

export interface TaskStepSpec {
  taskType: EngineeringTaskType;
  difficulty: TaskDifficulty;
  blastRadius: TaskBlastRadius;
  dataClass: TaskDataClass;
  requirements: {
    toolCalling: boolean;
    structuredOutput: boolean;
    contextTokens: number;
    expectedOutputTokens: number;
    streaming: boolean;
    latency: "interactive" | "normal" | "batch";
    estimatedTotalInputTokens: number;
    estimatedTotalOutputTokens: number;
  };
  checkpointId: string;
  idempotencyKey: string;
}

export interface CodingBenchmarkEvidence {
  modelId: string;
  family: string;
  benchmarkVersion: string;
  evidenceId: string;
  taskScores: Partial<Record<EngineeringTaskType, number>>;
  toolCallingPassed: boolean;
  structuredOutputPassed: boolean;
  plantedDefectFixPassed: boolean;
  measuredAt: string;
}

export interface ModelQuotaForecast {
  requestsPerMinuteRemaining: number;
  requestsPerDayRemaining: number;
  tokensPerMinuteRemaining: number;
  tokensPerDayRemaining: number;
  resetAt?: string;
}

export interface TaskRoutingCandidate {
  provider: string;
  modelId: string;
  family: string;
  freeAndAttested: boolean;
  allowedDataClasses: readonly TaskDataClass[];
  supportsToolCalling: boolean;
  supportsStructuredOutput: boolean;
  supportsStreaming: boolean;
  contextWindowTokens: number;
  safetySpecialized?: boolean;
  cooldownUntil?: string;
  recentFailureRate: number;
  quota?: ModelQuotaForecast;
  benchmark?: CodingBenchmarkEvidence;
  latencyScore: number;
}

export interface RoutingScoreBreakdown {
  quality: number;
  quotaHeadroom: number;
  contextFit: number;
  latency: number;
  reviewerDiversity: number;
  stickiness: number;
  total: number;
}

export interface TaskRoutingDecision {
  status: "selected" | "stopped";
  selected?: TaskRoutingCandidate;
  score?: RoutingScoreBreakdown;
  ranked: Array<{ modelId: string; score: RoutingScoreBreakdown }>;
  exclusions: Array<{ modelId: string; reasons: string[] }>;
  ledger: {
    taskType: EngineeringTaskType;
    difficulty: TaskDifficulty;
    blastRadius: TaskBlastRadius;
    dataClass: TaskDataClass;
    checkpointId: string;
    idempotencyKey: string;
    benchmarkBar: number;
    tieBreak: "score-descending-then-provider-then-model-id";
  };
}

export const CODING_BENCHMARK_BAR = 80;
export const CODING_BENCHMARK_VERSION = "engineering-director-coding-v1";

/** No model is admitted until real run evidence is recorded. Marketing claims and unit tests are not benchmark evidence. */
export const VERIFIED_CODING_BENCHMARKS: readonly CodingBenchmarkEvidence[] = [];

const SCORE_WEIGHTS: Record<EngineeringTaskType, Omit<RoutingScoreBreakdown, "total">> = {
  "plan-architect": { quality: 55, quotaHeadroom: 15, contextFit: 15, latency: 3, reviewerDiversity: 0, stickiness: 12 },
  implement: { quality: 45, quotaHeadroom: 25, contextFit: 12, latency: 8, reviewerDiversity: 0, stickiness: 10 },
  debug: { quality: 55, quotaHeadroom: 15, contextFit: 15, latency: 3, reviewerDiversity: 0, stickiness: 12 },
  "review-adversarial": { quality: 50, quotaHeadroom: 15, contextFit: 12, latency: 3, reviewerDiversity: 15, stickiness: 5 },
  "test-write": { quality: 45, quotaHeadroom: 25, contextFit: 12, latency: 8, reviewerDiversity: 0, stickiness: 10 },
  "summarize-compact": { quality: 45, quotaHeadroom: 30, contextFit: 10, latency: 10, reviewerDiversity: 0, stickiness: 5 },
  "classify-route": { quality: 45, quotaHeadroom: 30, contextFit: 10, latency: 10, reviewerDiversity: 0, stickiness: 5 },
};

export function createTaskStepSpec(input: {
  taskType: EngineeringTaskType;
  difficulty: TaskDifficulty;
  blastRadius: TaskBlastRadius;
  dataClass?: TaskDataClass;
  requirements: TaskStepSpec["requirements"];
  checkpointId: string;
}): TaskStepSpec {
  if (!input.checkpointId || input.checkpointId.length < 8 || input.checkpointId.length > 200) {
    throw new Error("Task routing requires a durable checkpoint ID before provider selection.");
  }
  const idempotencyKey = createHash("sha256")
    .update(`engineering-director:${input.taskType}:${input.checkpointId}`)
    .digest("hex");
  return {
    ...input,
    dataClass: input.dataClass ?? "sensitive",
    idempotencyKey,
  };
}

export function classifyTaskStep(input: unknown, checkpointId: string): TaskStepSpec {
  const text = typeof input === "string" ? input : JSON.stringify(input ?? "");
  const taskType: EngineeringTaskType =
    /\b(review|adversarial|challenge|audit|critique)\b/i.test(text) ? "review-adversarial" :
    /\b(debug|root cause|investigate|diagnos|trace|reproduce)\b/i.test(text) ? "debug" :
    /\b(test|specification|assertion|regression)\b/i.test(text) ? "test-write" :
    /\b(architect|architecture|plan|design|trade.?off)\b/i.test(text) ? "plan-architect" :
    /\b(summarize|summarise|compact|recap)\b/i.test(text) ? "summarize-compact" :
    /\b(classify|route|triage|label)\b/i.test(text) ? "classify-route" : "implement";
  const difficulty: TaskDifficulty = /\b(large|complex|systemic|cross.?cutting|high.?risk|multi.?step)\b/i.test(text)
    ? "hard" : /\b(trivial|typo|rename|format|one.?line)\b/i.test(text) ? "trivial" : "standard";
  const blastRadius: TaskBlastRadius = /\b(deploy|publish|delete|merge|charge|send|external|production|migrate)\b/i.test(text)
    ? "side-effecting" : "reversible";
  const estimatedInput = Math.max(1_024, Math.ceil(new TextEncoder().encode(text).length / 2));
  return createTaskStepSpec({
    taskType,
    difficulty,
    blastRadius,
    dataClass: "sensitive",
    checkpointId,
    requirements: {
      toolCalling: true,
      structuredOutput: true,
      contextTokens: Math.ceil(estimatedInput * 1.5),
      expectedOutputTokens: difficulty === "hard" ? 8_000 : 2_000,
      streaming: true,
      latency: "normal",
      estimatedTotalInputTokens: estimatedInput * (difficulty === "hard" ? 4 : 2),
      estimatedTotalOutputTokens: difficulty === "hard" ? 16_000 : 4_000,
    },
  });
}

function eligibleReasons(candidate: TaskRoutingCandidate, step: TaskStepSpec, now: number): string[] {
  const reasons: string[] = [];
  const benchmark = candidate.benchmark;
  if (!candidate.freeAndAttested) reasons.push("free-cost-attestation-or-credentials-missing");
  if (!candidate.allowedDataClasses.includes(step.dataClass)) reasons.push("data-class-not-permitted");
  if (candidate.safetySpecialized) reasons.push("safety-specialized-model-not-general-coder");
  if (step.requirements.toolCalling && !candidate.supportsToolCalling) reasons.push("tool-calling-unsupported");
  if (step.requirements.structuredOutput && !candidate.supportsStructuredOutput) reasons.push("structured-output-unsupported");
  if (step.requirements.streaming && !candidate.supportsStreaming) reasons.push("streaming-unsupported");
  if (candidate.contextWindowTokens < step.requirements.contextTokens + step.requirements.expectedOutputTokens) reasons.push("context-window-insufficient");
  if (!benchmark || benchmark.benchmarkVersion !== CODING_BENCHMARK_VERSION || !benchmark.evidenceId) {
    reasons.push("coding-benchmark-evidence-missing");
  } else {
    const score = benchmark.taskScores[step.taskType];
    if (score === undefined || score < CODING_BENCHMARK_BAR || !benchmark.plantedDefectFixPassed ||
        (step.requirements.toolCalling && !benchmark.toolCallingPassed) ||
        (step.requirements.structuredOutput && !benchmark.structuredOutputPassed)) {
      reasons.push("coding-benchmark-bar-not-met");
    }
  }
  if (!candidate.quota) reasons.push("quota-forecast-unavailable");
  else {
    if (candidate.quota.requestsPerMinuteRemaining < 1) reasons.push("per-minute-request-budget-insufficient");
    if (candidate.quota.requestsPerDayRemaining < 1) reasons.push("daily-request-budget-insufficient");
    if (candidate.quota.tokensPerMinuteRemaining < step.requirements.estimatedTotalInputTokens + step.requirements.expectedOutputTokens) reasons.push("per-minute-token-budget-insufficient");
    if (candidate.quota.tokensPerDayRemaining < step.requirements.estimatedTotalInputTokens + step.requirements.estimatedTotalOutputTokens) reasons.push("whole-task-daily-token-budget-insufficient");
  }
  if (candidate.cooldownUntil && Date.parse(candidate.cooldownUntil) > now) reasons.push("provider-in-cooldown");
  if (!Number.isFinite(candidate.recentFailureRate) || candidate.recentFailureRate > 0.2) reasons.push("recent-failure-rate-above-threshold");
  return reasons;
}

function scoreCandidate(
  candidate: TaskRoutingCandidate,
  step: TaskStepSpec,
  authorFamily?: string,
  currentModelId?: string,
): RoutingScoreBreakdown {
  const benchmarkScore = candidate.benchmark?.taskScores[step.taskType] ?? 0;
  const q = candidate.quota!;
  const tokenNeed = Math.max(1, step.requirements.estimatedTotalInputTokens + step.requirements.estimatedTotalOutputTokens);
  const quotaRatio = Math.min(
    q.requestsPerMinuteRemaining / 1,
    q.requestsPerDayRemaining / 1,
    q.tokensPerMinuteRemaining / Math.max(1, step.requirements.estimatedTotalInputTokens + step.requirements.expectedOutputTokens),
    q.tokensPerDayRemaining / tokenNeed,
    1,
  );
  const contextRatio = Math.min(1, candidate.contextWindowTokens / Math.max(1, step.requirements.contextTokens + step.requirements.expectedOutputTokens));
  const weights = SCORE_WEIGHTS[step.taskType];
  const quality = benchmarkScore / 100 * weights.quality;
  const quotaHeadroom = Math.max(0, quotaRatio) * weights.quotaHeadroom;
  const contextFit = contextRatio * weights.contextFit;
  const latency = Math.max(0, Math.min(1, candidate.latencyScore / 100)) * weights.latency;
  const reviewerDiversity = step.taskType === "review-adversarial" && authorFamily && candidate.family !== authorFamily
    ? weights.reviewerDiversity : 0;
  const stickiness = currentModelId === candidate.modelId ? weights.stickiness : 0;
  return {
    quality: round(quality), quotaHeadroom: round(quotaHeadroom), contextFit: round(contextFit),
    latency: round(latency), reviewerDiversity: round(reviewerDiversity), stickiness: round(stickiness),
    total: round(quality + quotaHeadroom + contextFit + latency + reviewerDiversity + stickiness),
  };
}
function round(value: number): number { return Math.round(value * 100) / 100; }

export function selectTaskModel(input: {
  step: TaskStepSpec;
  candidates: readonly TaskRoutingCandidate[];
  authorFamily?: string;
  currentModelId?: string;
  now?: number;
}): TaskRoutingDecision {
  const now = input.now ?? Date.now();
  const exclusions: TaskRoutingDecision["exclusions"] = [];
  const eligible: Array<{ candidate: TaskRoutingCandidate; score: RoutingScoreBreakdown }> = [];
  for (const candidate of input.candidates) {
    const reasons = eligibleReasons(candidate, input.step, now);
    if (reasons.length) exclusions.push({ modelId: candidate.modelId, reasons });
    else eligible.push({ candidate, score: scoreCandidate(candidate, input.step, input.authorFamily, input.currentModelId) });
  }
  eligible.sort((a, b) => b.score.total - a.score.total ||
    a.candidate.provider.localeCompare(b.candidate.provider) ||
    a.candidate.modelId.localeCompare(b.candidate.modelId));
  const winner = eligible[0];
  return {
    status: winner ? "selected" : "stopped",
    ...(winner ? { selected: winner.candidate, score: winner.score } : {}),
    ranked: eligible.map(({ candidate, score }) => ({ modelId: candidate.modelId, score })),
    exclusions,
    ledger: {
      taskType: input.step.taskType, difficulty: input.step.difficulty, blastRadius: input.step.blastRadius,
      dataClass: input.step.dataClass, checkpointId: input.step.checkpointId,
      idempotencyKey: input.step.idempotencyKey, benchmarkBar: CODING_BENCHMARK_BAR,
      tieBreak: "score-descending-then-provider-then-model-id",
    },
  };
}
