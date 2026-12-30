import { createHash } from "node:crypto";

export type EngineeringTaskType =
  | "plan-architect"
  | "implement"
  | "debug"
  | "review-adversarial"
  | "test-write"
  | "summarize-compact"
  | "classify-route"
  | "conversation"
  | "research"
  | "analysis"
  | "creative"
  | "game-development"
  | "learning"
  | "planning";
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
    contextEstimateVerified: boolean;
    expectedOutputTokens: number;
    streaming: boolean;
    latency: "interactive" | "normal" | "batch";
    estimatedTotalInputTokens: number;
    estimatedTotalOutputTokens: number;
  };
  checkpointId: string;
  idempotencyKey: string;
}

export interface TaskBenchmarkEvidence {
  modelId: string;
  family: string;
  benchmarkVersion: string;
  evidenceId: string;
  taskScores: Partial<Record<EngineeringTaskType, number>>;
  toolCallingPassed: boolean;
  structuredOutputPassed: boolean;
  plantedDefectFixPassed?: boolean;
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
  recentFailureRate?: number;
  quota?: ModelQuotaForecast;
  benchmark?: TaskBenchmarkEvidence;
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

export const TASK_BENCHMARK_BAR = 80;
export const MAX_PROVIDER_FALLBACKS_PER_TASK = 2;
export const TASK_BENCHMARK_VERSION = "axiom-general-task-v1";

/** No model is admitted until real run evidence is recorded for the requested task type. Marketing claims and unit tests are not benchmark evidence. */
export const VERIFIED_TASK_BENCHMARKS: readonly TaskBenchmarkEvidence[] = [];

export interface GoldenTaskBenchmarkCase {
  id: string;
  taskType: EngineeringTaskType;
  syntheticPrompt: string;
  requiredChecks: readonly ("functional-correctness" | "planted-defect-fix" | "tool-call-reliability" | "structured-output")[];
}

/** Synthetic task-admission fixtures define required coverage; they are not model results. */
export const GOLDEN_TASK_BENCHMARK_CASES: readonly GoldenTaskBenchmarkCase[] = [
  { id: "plan-architecture-01", taskType: "plan-architect", syntheticPrompt: "Design a small event queue with explicit retry and idempotency boundaries.", requiredChecks: ["functional-correctness", "structured-output"] },
  { id: "implement-parser-01", taskType: "implement", syntheticPrompt: "Implement a bounded parser for a synthetic line protocol and satisfy edge-case tests.", requiredChecks: ["functional-correctness", "tool-call-reliability"] },
  { id: "debug-planted-defect-01", taskType: "debug", syntheticPrompt: "Find and fix a planted off-by-one defect in a synthetic pagination function.", requiredChecks: ["planted-defect-fix", "functional-correctness"] },
  { id: "review-adversarial-01", taskType: "review-adversarial", syntheticPrompt: "Adversarially review a synthetic transaction handler and cite concrete invariant violations.", requiredChecks: ["functional-correctness", "structured-output"] },
  { id: "test-write-01", taskType: "test-write", syntheticPrompt: "Write regression tests for a synthetic cache invalidation bug.", requiredChecks: ["functional-correctness", "tool-call-reliability"] },
  { id: "summarize-compact-01", taskType: "summarize-compact", syntheticPrompt: "Compact a synthetic code-change history without losing decisions or checkpoint identifiers.", requiredChecks: ["functional-correctness", "structured-output"] },
  { id: "classify-route-01", taskType: "classify-route", syntheticPrompt: "Classify synthetic task steps into the declared policy schema and reject missing fields.", requiredChecks: ["functional-correctness", "structured-output"] },
  { id: "conversation-01", taskType: "conversation", syntheticPrompt: "Respond naturally to a user discussing an everyday topic, accurately and concisely.", requiredChecks: ["functional-correctness"] },
  { id: "research-01", taskType: "research", syntheticPrompt: "Research a synthetic topic, separate evidence from uncertainty, and cite supplied sources.", requiredChecks: ["functional-correctness", "structured-output"] },
  { id: "analysis-01", taskType: "analysis", syntheticPrompt: "Analyze a synthetic decision with assumptions, trade-offs, and a defensible conclusion.", requiredChecks: ["functional-correctness", "structured-output"] },
  { id: "creative-01", taskType: "creative", syntheticPrompt: "Create an original artifact that follows a detailed brief and constraints.", requiredChecks: ["functional-correctness"] },
  { id: "game-development-01", taskType: "game-development", syntheticPrompt: "Develop a playable game prototype with a complete core loop, controls, QA plan, and packaged build.", requiredChecks: ["functional-correctness", "tool-call-reliability", "structured-output"] },
  { id: "learning-01", taskType: "learning", syntheticPrompt: "Teach a synthetic technical concept with a correct explanation and useful example.", requiredChecks: ["functional-correctness"] },
  { id: "planning-01", taskType: "planning", syntheticPrompt: "Create an actionable multi-stage plan with dependencies and acceptance criteria.", requiredChecks: ["functional-correctness", "structured-output"] },
];

export interface FallbackCheckpoint {
  checkpointId: string;
  nextUncompletedStepId: string;
  completedStepIds: readonly string[];
  completedSideEffectKeys: readonly string[];
}
export interface RateLimitFallbackPlan {
  status: "switch" | "stopped";
  fromModelId: string;
  toModelId?: string;
  reason: "rate-limit" | "fallback-cap" | "no-eligible-model";
  cooldownUntil: string;
  resumeCheckpointId: string;
  replayStepId?: string;
  completedStepIds: readonly string[];
  completedSideEffectKeys: readonly string[];
  idempotencyKey: string;
  fallbackAttempt: number;
  selection?: TaskRoutingDecision;
}


export function retryAfterToCooldownUntil(retryAfter: string | null | undefined, now = Date.now()): string | undefined {
  const value = retryAfter?.trim();
  if (!value) return undefined;
  const timestamp = /^\d+(?:\.\d+)?$/.test(value)
    ? now + Number(value) * 1_000
    : Date.parse(value);
  return Number.isFinite(timestamp) && timestamp > now ? new Date(timestamp).toISOString() : undefined;
}

/** Plans a provider switch only at a durable checkpoint; completed steps/effects are never replayed. */
export function planRateLimitFallback(input: {
  step: TaskStepSpec;
  candidates: readonly TaskRoutingCandidate[];
  limitedModelId: string;
  cooldownUntil: string;
  checkpoint: FallbackCheckpoint;
  fallbackAttempts: number;
  maxFallbacks?: number;
  authorFamily?: string;
}): RateLimitFallbackPlan {
  if (input.checkpoint.checkpointId !== input.step.checkpointId ||
      !input.checkpoint.nextUncompletedStepId ||
      !Number.isFinite(Date.parse(input.cooldownUntil)) ||
      Date.parse(input.cooldownUntil) <= Date.now()) {
    throw new Error("Rate-limit fallback requires a future cooldown and the matching durable checkpoint.");
  }
  const maxFallbacks = input.maxFallbacks ?? MAX_PROVIDER_FALLBACKS_PER_TASK;
  if (input.fallbackAttempts >= maxFallbacks) {
    return {
      status: "stopped", fromModelId: input.limitedModelId, reason: "fallback-cap",
      cooldownUntil: input.cooldownUntil, resumeCheckpointId: input.checkpoint.checkpointId,
      completedStepIds: input.checkpoint.completedStepIds,
      completedSideEffectKeys: input.checkpoint.completedSideEffectKeys,
      idempotencyKey: input.step.idempotencyKey, fallbackAttempt: input.fallbackAttempts,
    };
  }
  const candidates = input.candidates.map((candidate) => candidate.modelId === input.limitedModelId
    ? { ...candidate, cooldownUntil: input.cooldownUntil }
    : candidate);
  const selection = selectTaskModel({
    step: input.step, candidates, authorFamily: input.authorFamily, currentModelId: input.limitedModelId,
  });
  if (selection.status !== "selected" || !selection.selected) {
    return {
      status: "stopped", fromModelId: input.limitedModelId, reason: "no-eligible-model",
      cooldownUntil: input.cooldownUntil, resumeCheckpointId: input.checkpoint.checkpointId,
      completedStepIds: input.checkpoint.completedStepIds,
      completedSideEffectKeys: input.checkpoint.completedSideEffectKeys,
      idempotencyKey: input.step.idempotencyKey, fallbackAttempt: input.fallbackAttempts,
      selection,
    };
  }
  return {
    status: "switch", fromModelId: input.limitedModelId, toModelId: selection.selected.modelId,
    reason: "rate-limit", cooldownUntil: input.cooldownUntil,
    resumeCheckpointId: input.checkpoint.checkpointId,
    replayStepId: input.checkpoint.nextUncompletedStepId,
    completedStepIds: input.checkpoint.completedStepIds,
    completedSideEffectKeys: input.checkpoint.completedSideEffectKeys,
    idempotencyKey: input.step.idempotencyKey,
    fallbackAttempt: input.fallbackAttempts + 1,
    selection,
  };
}

const SCORE_WEIGHTS: Record<EngineeringTaskType, Omit<RoutingScoreBreakdown, "total">> = {
  "plan-architect": { quality: 55, quotaHeadroom: 15, contextFit: 15, latency: 3, reviewerDiversity: 0, stickiness: 12 },
  implement: { quality: 45, quotaHeadroom: 25, contextFit: 12, latency: 8, reviewerDiversity: 0, stickiness: 10 },
  debug: { quality: 55, quotaHeadroom: 15, contextFit: 15, latency: 3, reviewerDiversity: 0, stickiness: 12 },
  "review-adversarial": { quality: 50, quotaHeadroom: 15, contextFit: 12, latency: 3, reviewerDiversity: 15, stickiness: 5 },
  "test-write": { quality: 45, quotaHeadroom: 25, contextFit: 12, latency: 8, reviewerDiversity: 0, stickiness: 10 },
  "summarize-compact": { quality: 45, quotaHeadroom: 30, contextFit: 10, latency: 10, reviewerDiversity: 0, stickiness: 5 },
  "classify-route": { quality: 45, quotaHeadroom: 30, contextFit: 10, latency: 10, reviewerDiversity: 0, stickiness: 5 },
  conversation: { quality: 45, quotaHeadroom: 25, contextFit: 10, latency: 15, reviewerDiversity: 0, stickiness: 5 },
  research: { quality: 55, quotaHeadroom: 15, contextFit: 15, latency: 5, reviewerDiversity: 5, stickiness: 5 },
  analysis: { quality: 55, quotaHeadroom: 15, contextFit: 15, latency: 5, reviewerDiversity: 5, stickiness: 5 },
  creative: { quality: 45, quotaHeadroom: 20, contextFit: 10, latency: 10, reviewerDiversity: 5, stickiness: 10 },
  "game-development": { quality: 55, quotaHeadroom: 15, contextFit: 15, latency: 5, reviewerDiversity: 5, stickiness: 5 },
  learning: { quality: 50, quotaHeadroom: 20, contextFit: 15, latency: 5, reviewerDiversity: 0, stickiness: 10 },
  planning: { quality: 55, quotaHeadroom: 15, contextFit: 15, latency: 5, reviewerDiversity: 5, stickiness: 5 },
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
    /\b(architect|architecture)\b/i.test(text) ? "plan-architect" :
    /\b(research|sources|citations|fact.?check|look up)\b/i.test(text) ? "research" :
    /\b(analy[sz]e|analysis|evaluate|compare|trade.?off|reason)\b/i.test(text) ? "analysis" :
    /\b(game|gameplay|video game|game development|game dev|unity|unreal|godot|level design|game mechanic|playable prototype|game loop|quest system|npc|multiplayer game)\b/i.test(text) ? "game-development" :
    /\b(creative|story|poem|brainstorm|invent|gimp|blender scene|blender project|3d model|modeling|modelling|sculpt|render|texture|uv map|material|animation|image edit|composit|retouch|illustrat|graphic design|visual asset|sprite|mesh)\b/i.test(text) ? "creative" :
    /\b(teach|learn|explain|tutorial|lesson|understand)\b/i.test(text) ? "learning" :
    /\b(plan|roadmap|schedule|strategy|milestones)\b/i.test(text) ? "planning" :
    /\b(summarize|summarise|compact|recap|translate|rewrite|format)\b/i.test(text) ? "summarize-compact" :
    /\b(classify|route|triage|label)\b/i.test(text) ? "classify-route" :
    /\b(what is|who is|when is|where is|why is|quick question|define briefly)\b/i.test(text) ? "conversation" :
    /\b(build|create|develop|implement|code|program|script|automation|refactor|scaffold|debug|fix|write code)\b/i.test(text) ? "implement" : "conversation";
  const difficulty: TaskDifficulty = /\b(large|complex|systemic|cross.?cutting|high.?risk|multi.?step)\b/i.test(text)
    ? "hard" : /\b(trivial|typo|rename|format|one.?line)\b/i.test(text) ? "trivial" : "standard";
  const blastRadius: TaskBlastRadius = /\b(deploy|publish|delete|merge|charge|send|external|production|migrate)\b/i.test(text)
    ? "side-effecting" : "reversible";
  const estimatedInput = Math.max(1_024, Math.ceil(new TextEncoder().encode(text).length / 2));
  const interactiveConversation = taskType === "conversation";
  const gameProduction = taskType === "game-development";
  const creativeProduction = gameProduction || /\b(gimp|blender scene|blender project|3d model|modeling|modelling|sculpt|render|texture|uv map|material|animation|image edit|composit|retouch|illustrat|graphic design|visual asset|sprite|mesh)\b/i.test(text);
  const toolCalling = creativeProduction || !["conversation", "creative", "learning", "summarize-compact"].includes(taskType);
  const structuredOutput = creativeProduction || !["conversation", "creative", "learning"].includes(taskType);
  const expectedOutputTokens = difficulty === "hard" || gameProduction ? 8_000 :
    interactiveConversation ? 1_200 :
    taskType === "creative" ? 4_000 :
    taskType === "learning" ? 3_000 : 2_000;
  const totalInputMultiplier = difficulty === "hard" || gameProduction ? 4 : interactiveConversation ? 1 : 2;
  return createTaskStepSpec({
    taskType,
    difficulty,
    blastRadius,
    dataClass: "sensitive",
    checkpointId,
    requirements: {
      toolCalling,
      structuredOutput,
      contextTokens: Math.ceil(estimatedInput * 1.5),
      contextEstimateVerified: false,
      expectedOutputTokens,
      streaming: true,
      latency: interactiveConversation ? "interactive" : "normal",
      estimatedTotalInputTokens: estimatedInput * totalInputMultiplier,
      estimatedTotalOutputTokens: expectedOutputTokens * (difficulty === "hard" ? 2 : 1),
    },
  });
}

function eligibleReasons(candidate: TaskRoutingCandidate, step: TaskStepSpec, now: number): string[] {
  const reasons: string[] = [];
  const benchmark = candidate.benchmark;
  if (!candidate.freeAndAttested) reasons.push("free-cost-attestation-or-credentials-missing");
  if (!candidate.allowedDataClasses.includes(step.dataClass)) reasons.push("data-class-not-permitted");
  if (candidate.safetySpecialized) reasons.push("safety-specialized-model-not-general-purpose");
  if (step.requirements.toolCalling && !candidate.supportsToolCalling) reasons.push("tool-calling-unsupported");
  if (step.requirements.structuredOutput && !candidate.supportsStructuredOutput) reasons.push("structured-output-unsupported");
  if (step.requirements.streaming && !candidate.supportsStreaming) reasons.push("streaming-unsupported");
  if (!step.requirements.contextEstimateVerified) reasons.push("context-estimate-unverified");
  if (candidate.contextWindowTokens < step.requirements.contextTokens + step.requirements.expectedOutputTokens) reasons.push("context-window-insufficient");
  if (!benchmark || benchmark.benchmarkVersion !== TASK_BENCHMARK_VERSION || !benchmark.evidenceId) {
    reasons.push("task-benchmark-evidence-missing");
  } else {
    if (benchmark.modelId !== candidate.modelId || benchmark.family !== candidate.family) {
      reasons.push("task-benchmark-model-or-family-mismatch");
    }
    const score = benchmark.taskScores[step.taskType];
    if (score === undefined || !Number.isFinite(score) || score < TASK_BENCHMARK_BAR || score > 100 ||
        (step.taskType === "debug" && !benchmark.plantedDefectFixPassed) ||
        (step.requirements.toolCalling && !benchmark.toolCallingPassed) ||
        (step.requirements.structuredOutput && !benchmark.structuredOutputPassed)) {
      reasons.push("task-benchmark-bar-not-met");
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
  if (candidate.recentFailureRate === undefined) reasons.push("health-history-unavailable");
  else if (!Number.isFinite(candidate.recentFailureRate) || candidate.recentFailureRate > 0.2) reasons.push("recent-failure-rate-above-threshold");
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
  const quotaRatio = Math.max(0, Math.min(
    q.requestsPerMinuteRemaining / 1,
    q.requestsPerDayRemaining / 1,
    q.tokensPerMinuteRemaining / Math.max(1, step.requirements.estimatedTotalInputTokens + step.requirements.expectedOutputTokens),
    q.tokensPerDayRemaining / tokenNeed,
  ));
  const quotaHeadroomRatio = Math.min(1, Math.log1p(quotaRatio) / Math.log(101));
  const contextRequired = Math.max(1, step.requirements.contextTokens + step.requirements.expectedOutputTokens);
  const contextRatio = Math.max(0, Math.min(1, 1 - contextRequired / candidate.contextWindowTokens));
  const weights = SCORE_WEIGHTS[step.taskType];
  const quality = benchmarkScore / 100 * weights.quality;
  const quotaHeadroom = quotaHeadroomRatio * weights.quotaHeadroom;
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
      idempotencyKey: input.step.idempotencyKey, benchmarkBar: TASK_BENCHMARK_BAR,
      tieBreak: "score-descending-then-provider-then-model-id",
    },
  };
}
