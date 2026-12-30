import { describe, expect, it, vi } from "vitest";
import { classifyTaskStep } from "./task-routing-policy.js";
import { createProviderPoolModelSelection } from "./provider-pool-runtime.js";

const taskStepId = "task-step-00000001";
const taskStep = classifyTaskStep("Implement a standard change", taskStepId);
taskStep.dataClass = "public-synthetic";
const access = {
  taskStepId,
  taskStep,
  tier: "workhorse" as const,
  dataClassification: "non-sensitive" as const,
  isAuthorizedInternalOwner: true,
  singleOwnerInternalDeployment: true,
  requiresToolCalling: true,
};

describe("provider pool runtime evidence gates", () => {
  it("logs the task classification, checkpoint, and exclusions before stopping", () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      expect(() => createProviderPoolModelSelection(access, {
        GROQ_API_KEY: "groq-test-key",
        GROQ_FREE_PLAN_CONFIRMED: "true",
      })).toThrow(/No benchmark-admitted model is currently eligible/);
      expect(log).toHaveBeenCalledWith("engineering_director.model_routing_decision", expect.objectContaining({
        taskType: "implement",
        checkpointId: taskStep.checkpointId,
        status: "stopped",
        exclusions: expect.any(Array),
      }));
    } finally {
      log.mockRestore();
    }
  });
  it("does not select Nemotron by preference or provider availability without benchmark evidence", () => {
    expect(() => createProviderPoolModelSelection({
      ...access,
      tier: "reasoning",
      preferredNvidiaModelId: "nvidia/nemotron-3-ultra-550b-a55b",
    }, {
      NVIDIA_API_KEY: "nvidia-test-key",
      NVIDIA_FREE_TRIAL_CONFIRMED: "true",
      NVIDIA_INTERNAL_EVALUATION_ENABLED: "true",
    })).toThrow(/No benchmark-admitted model is currently eligible/);
  });

  it("does not send a Groq request until benchmark evidence and a live quota forecast exist", () => {
    expect(() => createProviderPoolModelSelection(access, {
      GROQ_API_KEY: "groq-test-key",
      GROQ_FREE_PLAN_CONFIRMED: "true",
    })).toThrow(/task-benchmark-evidence-missing/);
  });

  it("does not treat configured quota self-caps as remaining quota headroom", () => {
    expect(() => createProviderPoolModelSelection(access, {
      CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      CLOUDFLARE_API_TOKEN: "cf-test-token",
      CLOUDFLARE_FREE_PLAN_CONFIRMED: "true",
    })).toThrow(/quota-forecast-unavailable/);
  });

  it("fails closed for sensitive inputs even when a free provider credential exists", () => {
    const sensitiveStep = { ...taskStep, dataClass: "sensitive" as const };
    expect(() => createProviderPoolModelSelection({
      ...access,
      taskStep: sensitiveStep,
      dataClassification: "sensitive",
    }, {
      GROQ_API_KEY: "groq-test-key",
      GROQ_FREE_PLAN_CONFIRMED: "true",
    })).toThrow(/data-class-not-permitted/);
  });
});
