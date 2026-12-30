import { describe, expect, it } from "vitest";
import {
  TASK_BENCHMARK_BAR,
  TASK_BENCHMARK_VERSION,
  GOLDEN_TASK_BENCHMARK_CASES,
  classifyTaskStep,
  createTaskStepSpec,
  selectTaskModel,
  planRateLimitFallback,
  retryAfterToCooldownUntil,
  type TaskBenchmarkEvidence,
  type TaskRoutingCandidate,
} from "./task-routing-policy.js";

const benchmark = (modelId: string, family = "nvidia"): TaskBenchmarkEvidence => ({
  modelId,
  family,
  benchmarkVersion: TASK_BENCHMARK_VERSION,
  evidenceId: `golden-${modelId}`,
  taskScores: {
    "plan-architect": 91, implement: 90, debug: 92, "review-adversarial": 89,
    "test-write": 90, "summarize-compact": 88, "classify-route": 90,
    conversation: 90, research: 90, analysis: 90, creative: 90, "game-development": 90, learning: 90, planning: 90,
  },
  toolCallingPassed: true,
  structuredOutputPassed: true,
  plantedDefectFixPassed: true,
  measuredAt: "2026-12-25T00:00:00.000Z",
});
const candidate = (modelId: string, overrides: Partial<TaskRoutingCandidate> = {}): TaskRoutingCandidate => ({
  provider: "nvidia-nim",
  modelId,
  family: "nvidia",
  freeAndAttested: true,
  allowedDataClasses: ["public-synthetic", "private-code"],
  supportsToolCalling: true,
  supportsStructuredOutput: true,
  supportsStreaming: true,
  contextWindowTokens: 128_000,
  recentFailureRate: 0,
  quota: {
    requestsPerMinuteRemaining: 10,
    requestsPerDayRemaining: 100,
    tokensPerMinuteRemaining: 100_000,
    tokensPerDayRemaining: 1_000_000,
  },
  benchmark: benchmark(modelId),
  latencyScore: 80,
  ...overrides,
});
const step = createTaskStepSpec({
  taskType: "implement", difficulty: "standard", blastRadius: "reversible",
  dataClass: "public-synthetic", checkpointId: "checkpoint-12345678",
  requirements: {
    toolCalling: true, structuredOutput: true, contextTokens: 16_000, contextEstimateVerified: true,
    expectedOutputTokens: 2_000, streaming: true, latency: "normal",
    estimatedTotalInputTokens: 20_000, estimatedTotalOutputTokens: 4_000,
  },
});

describe("per-step evidence-gated model routing", () => {
  it("classifies a task before provider selection and defaults data to sensitive", () => {
    const classified = classifyTaskStep("Debug the root cause and write a regression test", "turn-12345678");
    expect(classified.taskType).toBe("debug");
    expect(classified.dataClass).toBe("sensitive");
    expect(classified.checkpointId).toBe("turn-12345678");
    expect(classified.idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    ["Hi, let us chat about the weekend.", "conversation"],
    ["What is an event loop?", "conversation"],
    ["Research this topic and provide sources.", "research"],
    ["Analyze the trade-offs and compare options.", "analysis"],
    ["Write a creative story with an original premise.", "creative"],
    ["Teach me how database indexes work.", "learning"],
    ["Create a roadmap with milestones and dependencies.", "planning"],
    ["Tell me about the history of the printing press.", "conversation"],
    ["What do you think about remote work?", "conversation"],
    ["Build a small browser game.", "game-development"],
  ] as const)("classifies general-purpose request %s as %s", (prompt, expected) => {
    expect(classifyTaskStep(prompt, "general-task-123").taskType).toBe(expected);
  });

  it("keeps ordinary conversation lightweight and does not require tools or structured output", () => {
    const task = classifyTaskStep("Hi, how are you? Let's talk.", "chat-turn-123");
    expect(task.taskType).toBe("conversation");
    expect(task.requirements).toMatchObject({
      toolCalling: false,
      structuredOutput: false,
      latency: "interactive",
      expectedOutputTokens: 1_200,
      estimatedTotalInputTokens: expect.any(Number),
    });
  });

  it("routes game creation to the dedicated production workflow with tools, structured planning, and a full production budget", () => {
    for (const prompt of [
      "Build a small browser game.",
      "Create a Unity game with a complete gameplay loop.",
      "Design a Godot platformer with levels and quests.",
    ]) {
      const game = classifyTaskStep(prompt, "game-production-0001");
      expect(game.taskType).toBe("game-development");
      expect(game.requirements.toolCalling).toBe(true);
      expect(game.requirements.structuredOutput).toBe(true);
      expect(game.requirements.expectedOutputTokens).toBe(8_000);
      expect(game.requirements.estimatedTotalInputTokens).toBeGreaterThan(1_024);
    }
  });

  it("routes GIMP image editing and Blender scene production to tool-enabled creative workflows", () => {
    const gimp = classifyTaskStep("Use GIMP to edit this texture and preserve its layers.", "gimp-task-0001");
    const blender = classifyTaskStep("Create a Blender scene with a low-poly forest.", "blender-task-0001");
    const render = classifyTaskStep("Build a 3D model and render a turntable.", "render-task-0001");
    expect(gimp.taskType).toBe("creative");
    expect(blender.taskType).toBe("creative");
    expect(render.taskType).toBe("creative");
    expect(gimp.requirements.toolCalling).toBe(true);
    expect(gimp.requirements.structuredOutput).toBe(true);
    expect(blender.requirements.toolCalling).toBe(true);
    expect(render.requirements.toolCalling).toBe(true);
    expect(classifyTaskStep("Write a Blender Python script to automate exports.", "blender-code-0001").taskType).toBe("implement");
  });

  it("requires research tools while keeping creative and learning tasks on direct response paths", () => {
    const research = classifyTaskStep("Research this topic and cite sources.", "research-turn-123");
    const creative = classifyTaskStep("Write a creative short story.", "creative-turn-123");
    const learning = classifyTaskStep("Teach me how indexes work.", "learning-turn-123");
    expect(research.requirements.toolCalling).toBe(true);
    expect(research.requirements.structuredOutput).toBe(true);
    expect(creative.requirements.toolCalling).toBe(false);
    expect(learning.requirements.toolCalling).toBe(false);
  });

  it("requires a durable checkpoint before selection", () => {
    expect(() => createTaskStepSpec({
      taskType: "implement", difficulty: "standard", blastRadius: "reversible",
      checkpointId: "", requirements: step.requirements,
    })).toThrow("durable checkpoint ID");
  });

  it("stops when benchmark evidence is absent, even if provider is free and available", () => {
    const result = selectTaskModel({ step, candidates: [candidate("nvidia/nemotron-3-ultra-550b-a55b", { benchmark: undefined })] });
    expect(result.status).toBe("stopped");
    expect(result.exclusions[0]?.reasons).toContain("task-benchmark-evidence-missing");
  });

  it("requires planted-defect evidence only for debug tasks", () => {
    const evidence = benchmark("conversation-model");
    evidence.plantedDefectFixPassed = false;
    const classifiedConversation = classifyTaskStep("Tell me about astronomy.", "conversation-turn-123");
    const conversation = {
      ...classifiedConversation,
      dataClass: "public-synthetic" as const,
      requirements: { ...classifiedConversation.requirements, contextEstimateVerified: true },
    };
    const conversationResult = selectTaskModel({
      step: conversation,
      candidates: [candidate("conversation-model", { benchmark: evidence })],
    });
    expect(conversationResult.status).toBe("selected");

    const debug = { ...conversation, taskType: "debug" as const };
    const debugResult = selectTaskModel({
      step: debug,
      candidates: [candidate("conversation-model", { benchmark: evidence })],
    });
    expect(debugResult.status).toBe("stopped");
    expect(debugResult.exclusions[0]?.reasons).toContain("task-benchmark-bar-not-met");
  });

  it("excludes a model below the task-specific coder benchmark bar", () => {
    const weak = benchmark("weak-model");
    weak.taskScores.implement = TASK_BENCHMARK_BAR - 1;
    const result = selectTaskModel({ step, candidates: [candidate("weak-model", { benchmark: weak })] });
    expect(result.status).toBe("stopped");
    expect(result.exclusions[0]?.reasons).toContain("task-benchmark-bar-not-met");
  });

  it("excludes providers whose free attestation or data-class permission fails", () => {
    const result = selectTaskModel({
      step: { ...step, dataClass: "sensitive" },
      candidates: [candidate("gemini", { provider: "gemini", allowedDataClasses: ["public-synthetic"], freeAndAttested: false })],
    });
    expect(result.status).toBe("stopped");
    expect(result.exclusions[0]?.reasons).toContain("free-cost-attestation-or-credentials-missing");
    expect(result.exclusions[0]?.reasons).toEqual(expect.arrayContaining([
      "free-cost-attestation-or-credentials-missing", "data-class-not-permitted",
    ]));
  });

  it("excludes tool-incapable, structured-output-incapable, and context-too-small models", () => {
    const result = selectTaskModel({
      step,
      candidates: [candidate("limited", {
        supportsToolCalling: false, supportsStructuredOutput: false, contextWindowTokens: 8_000,
      })],
    });
    expect(result.exclusions[0]?.reasons).toEqual(expect.arrayContaining([
      "tool-calling-unsupported", "structured-output-unsupported", "context-window-insufficient",
    ]));
  });

  it("blocks whole-task quota insufficiency and provider cooldown", () => {
    const result = selectTaskModel({
      step,
      now: Date.parse("2026-12-25T12:00:00.000Z"),
      candidates: [candidate("rate-limited", {
        quota: { requestsPerMinuteRemaining: 1, requestsPerDayRemaining: 1, tokensPerMinuteRemaining: 100_000, tokensPerDayRemaining: 10_000 },
        cooldownUntil: "2026-12-25T12:10:00.000Z",
      })],
    });
    expect(result.status).toBe("stopped");
    expect(result.exclusions[0]?.reasons).toContain("whole-task-daily-token-budget-insufficient");
    expect(result.exclusions[0]?.reasons).toContain("provider-in-cooldown");
  });

  it("prefers a different model family for adversarial review when possible", () => {
    const reviewStep = { ...step, taskType: "review-adversarial" as const };
    const sameFamily = candidate("author-family-reviewer", { family: "author-family", benchmark: benchmark("author-family-reviewer", "author-family") });
    const otherFamily = candidate("independent-reviewer", { provider: "cloudflare", family: "different-family", benchmark: benchmark("independent-reviewer", "different-family") });
    const result = selectTaskModel({ step: reviewStep, candidates: [sameFamily, otherFamily], authorFamily: "author-family" });
    expect(result.selected?.modelId).toBe("independent-reviewer");
    expect(result.score?.reviewerDiversity).toBeGreaterThan(0);
  });

  it("selects Nemotron when it is benchmarked, permitted, and wins the evidence-weighted score", () => {
    const nemotron = candidate("nvidia/nemotron-3-ultra-550b-a55b", {
      benchmark: benchmark("nvidia/nemotron-3-ultra-550b-a55b", "nvidia"),
      quota: { requestsPerMinuteRemaining: 30, requestsPerDayRemaining: 300, tokensPerMinuteRemaining: 90_000, tokensPerDayRemaining: 900_000 },
    });
    const other = candidate("qwen/qwen3.8-27b", {
      provider: "groq", family: "qwen",
      benchmark: { ...benchmark("qwen/qwen3.8-27b", "qwen"), taskScores: { ...benchmark("qwen/qwen3.8-27b").taskScores, implement: 83 } },
      quota: { requestsPerMinuteRemaining: 1, requestsPerDayRemaining: 3, tokensPerMinuteRemaining: 25_000, tokensPerDayRemaining: 40_000 },
    });
    const result = selectTaskModel({ step, candidates: [other, nemotron] });
    expect(result.selected?.modelId).toBe("nvidia/nemotron-3-ultra-550b-a55b");
    expect(result.score?.total).toBeGreaterThan(0);
    expect(result.ledger.benchmarkBar).toBe(TASK_BENCHMARK_BAR);
  });

  it("does not pick Nemotron merely because it is available or preferred", () => {
    const nemotron = candidate("nvidia/nemotron-3-ultra-550b-a55b", {
      benchmark: undefined,
      allowedDataClasses: ["public-synthetic"],
    });
    const groq = candidate("qwen/qwen3.8-27b", {
      provider: "groq", family: "qwen",
      benchmark: benchmark("qwen/qwen3.8-27b", "qwen"),
    });
    const result = selectTaskModel({ step, candidates: [nemotron, groq] });
    expect(result.selected?.modelId).toBe("qwen/qwen3.8-27b");
    expect(result.exclusions[0]?.reasons).toContain("task-benchmark-evidence-missing");
  });

  it("records the selected score breakdown and deterministic tie-break", () => {
    const a = candidate("model-a", { provider: "provider-a" });
    const b = candidate("model-b", { provider: "provider-b" });
    const result = selectTaskModel({ step, candidates: [b, a] });
    expect(result.status).toBe("selected");
    expect(result.ranked).toHaveLength(2);
    expect(result.ledger.tieBreak).toBe("score-descending-then-provider-then-model-id");
    expect(result.score).toHaveProperty("quality");
    expect(result.score).toHaveProperty("quotaHeadroom");
    expect(result.score).toHaveProperty("contextFit");
  });


  it("defines golden synthetic benchmark coverage for every task type", () => {
    expect(new Set(GOLDEN_TASK_BENCHMARK_CASES.map((item) => item.taskType)).size).toBe(13);
    expect(GOLDEN_TASK_BENCHMARK_CASES.some((item) => item.requiredChecks.includes("planted-defect-fix"))).toBe(true);
    expect(GOLDEN_TASK_BENCHMARK_CASES.some((item) => item.requiredChecks.includes("tool-call-reliability"))).toBe(true);
    expect(GOLDEN_TASK_BENCHMARK_CASES.some((item) => item.requiredChecks.includes("structured-output"))).toBe(true);
  });

  it("plans rate-limit fallback at the checkpoint without replaying completed side effects", () => {
    const fallback = candidate("fallback-model", { provider: "cloudflare", family: "qwen-cloudflare", benchmark: benchmark("fallback-model", "qwen-cloudflare") });
    const limited = candidate("limited-model", { cooldownUntil: new Date(Date.now() + 60_000).toISOString() });
    const cooldownUntil = new Date(Date.now() + 60_000).toISOString();
    const plan = planRateLimitFallback({
      step,
      candidates: [limited, fallback],
      limitedModelId: "limited-model",
      cooldownUntil,
      checkpoint: {
        checkpointId: step.checkpointId,
        nextUncompletedStepId: "step-unfinished-02",
        completedStepIds: ["step-finished-01"],
        completedSideEffectKeys: ["publish:commit-abc"],
      },
      fallbackAttempts: 0,
      maxFallbacks: 2,
    });
    expect(plan.status).toBe("switch");
    expect(plan.toModelId).toBe("fallback-model");
    expect(plan.resumeCheckpointId).toBe(step.checkpointId);
    expect(plan.replayStepId).toBe("step-unfinished-02");
    expect(plan.completedStepIds).toEqual(["step-finished-01"]);
    expect(plan.completedSideEffectKeys).toEqual(["publish:commit-abc"]);
    expect(plan.idempotencyKey).toBe(step.idempotencyKey);
    expect(plan.fallbackAttempt).toBe(1);
  });

  it("stops at the fallback cap and preserves checkpoint state", () => {
    const cooldownUntil = new Date(Date.now() + 60_000).toISOString();
    const plan = planRateLimitFallback({
      step,
      candidates: [candidate("limited-model")],
      limitedModelId: "limited-model",
      cooldownUntil,
      checkpoint: {
        checkpointId: step.checkpointId,
        nextUncompletedStepId: "step-unfinished-02",
        completedStepIds: ["step-finished-01"],
        completedSideEffectKeys: ["write:workspace-file"],
      },
      fallbackAttempts: 2,
      maxFallbacks: 2,
    });
    expect(plan.status).toBe("stopped");
    expect(plan.reason).toBe("fallback-cap");
    expect(plan.completedSideEffectKeys).toEqual(["write:workspace-file"]);
    expect(plan.resumeCheckpointId).toBe(step.checkpointId);
  });


  it("rejects benchmark evidence for a different model or model family", () => {
    const mismatched = candidate("actual-model", {
      benchmark: benchmark("other-model", "nvidia"),
    });
    const result = selectTaskModel({ step, candidates: [mismatched] });
    expect(result.status).toBe("stopped");
    expect(result.exclusions[0]?.reasons).toContain("task-benchmark-model-or-family-mismatch");
  });

  it("converts Retry-After seconds or HTTP dates into a bounded cooldown timestamp", () => {
    const now = Date.parse("2026-12-25T12:00:00.000Z");
    expect(retryAfterToCooldownUntil("45", now)).toBe("2026-12-25T12:00:45.000Z");
    expect(retryAfterToCooldownUntil("invalid", now)).toBeUndefined();
    expect(retryAfterToCooldownUntil("30", now - 60_000)).toBe("2026-12-25T11:59:30.000Z");
  });

  it("rejects safety-specialized models from general-purpose routing", () => {
    const result = selectTaskModel({ step, candidates: [candidate("safety-model", { safetySpecialized: true })] });
    expect(result.exclusions[0]?.reasons).toContain("safety-specialized-model-not-general-purpose");
  });
});
