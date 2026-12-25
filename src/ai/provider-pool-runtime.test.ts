import { describe, expect, it } from "vitest";
import { createProviderPoolModelSelection } from "./provider-pool-runtime.js";

const taskStepId = "task-step-00000001";
const access = {
  dataClassification: "non-sensitive" as const,
  isAuthorizedInternalOwner: true,
  singleOwnerInternalDeployment: true,
};
const geminiEnvironment = {
  GEMINI_API_KEY: "gemini-test-key",
  GEMINI_FREE_TIER_CONFIRMED: "true",
  GEMINI_FLASH_LITE_RPD_CAP: "500",
  GEMINI_FLASH_LITE_RPM_CAP: "10",
  GEMINI_FLASH_LITE_TPM_CAP: "100000",
  GEMINI_FLASH_RPD_CAP: "20",
  GEMINI_FLASH_RPM_CAP: "5",
  GEMINI_FLASH_TPM_CAP: "100000",
};

describe("provider pool runtime", () => {
  it("selects the workhorse Gemini Flash-Lite when the verified free tier is configured", () => {
    const selection = createProviderPoolModelSelection({
      taskStepId,
      tier: "workhorse",
      ...access,
      requiresToolCalling: true,
    }, geminiEnvironment);
    expect(selection.provider).toBe("gemini");
    expect(selection.modelId).toBe("gemini-3.5-flash-lite");
    expect(selection.disclosure).toContain("improve Google products");
  });

  it("keeps sensitive code on Groq even when Gemini is configured", () => {
    const selection = createProviderPoolModelSelection({
      taskStepId,
      tier: "workhorse",
      dataClassification: "sensitive",
      isAuthorizedInternalOwner: true,
      singleOwnerInternalDeployment: true,
      requiresToolCalling: true,
    }, { ...geminiEnvironment, GROQ_API_KEY: "groq-test-key", GROQ_FREE_PLAN_CONFIRMED: "true" });
    expect(selection.provider).toBe("groq");
    expect(selection.modelId).toBe("openai/gpt-oss-120b");
  });

  it("selects NVIDIA Nemotron only for an explicitly authorized single-owner evaluation", () => {
    const selection = createProviderPoolModelSelection({
      taskStepId,
      tier: "reasoning",
      ...access,
      requiresToolCalling: true,
    }, {
      NVIDIA_API_KEY: "nvidia-test-key",
      NVIDIA_FREE_TRIAL_CONFIRMED: "true",
      NVIDIA_INTERNAL_EVALUATION_ENABLED: "true",
    });
    expect(selection.provider).toBe("nvidia-nim");
    expect(selection.disclosure).toContain("internal testing/evaluation only");
  });

  it("removes NVIDIA when the app is no longer single-owner", () => {
    const selection = createProviderPoolModelSelection({
      taskStepId,
      tier: "reasoning",
      dataClassification: "non-sensitive",
      isAuthorizedInternalOwner: true,
      singleOwnerInternalDeployment: false,
      requiresToolCalling: true,
    }, {
      NVIDIA_API_KEY: "nvidia-test-key",
      NVIDIA_INTERNAL_EVALUATION_ENABLED: "true",
      ...geminiEnvironment,
    });
    expect(selection.provider).toBe("gemini");
  });

  it("uses Cloudflare Gemma 4 for small tasks including tool calling", () => {
    const env = { CLOUDFLARE_ACCOUNT_ID: "a".repeat(32), CLOUDFLARE_API_TOKEN: "cf-test-token", CLOUDFLARE_FREE_PLAN_CONFIRMED: "true" };
    const selection = createProviderPoolModelSelection({
      taskStepId,
      tier: "small",
      dataClassification: "public",
      isAuthorizedInternalOwner: false,
      singleOwnerInternalDeployment: false,
      requiresToolCalling: true,
    }, env);
    expect(selection.provider).toBe("cloudflare");
    expect(selection.modelId).toBe("@cf/google/gemma-4-26b-a4b-it");
  });

  it("keeps Cloudflare eligible for tool tasks because Gemma 4 supports function calling", () => {
    const env = { CLOUDFLARE_ACCOUNT_ID: "a".repeat(32), CLOUDFLARE_API_TOKEN: "cf-test-token", CLOUDFLARE_FREE_PLAN_CONFIRMED: "true" };
    expect(() => createProviderPoolModelSelection({
      taskStepId,
      tier: "small",
      dataClassification: "public",
      isAuthorizedInternalOwner: false,
      singleOwnerInternalDeployment: false,
      requiresToolCalling: true,
    }, env)).not.toThrow();
  });
});
