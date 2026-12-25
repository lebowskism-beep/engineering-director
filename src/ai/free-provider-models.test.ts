import { describe, expect, it } from "vitest";
import { createFreeProviderModelSelection } from "./free-provider-models.js";

const taskStepId = "task-step-00000001";
const cloudflareAccountId = "a".repeat(32);

describe("direct free provider adapters", () => {
  it("creates Gemini Flash-Lite only with verified account-specific caps", () => {
    const selection = createFreeProviderModelSelection(
      "gemini-3.5-flash-lite",
      taskStepId,
      { dataClassification: "non-sensitive", isAuthorizedInternalOwner: true, singleOwnerInternalDeployment: true },
      {
        GEMINI_API_KEY: "test-gemini-key",
        GEMINI_FREE_TIER_CONFIRMED: "true",
        GEMINI_FLASH_LITE_RPD_CAP: "500",
        GEMINI_FLASH_LITE_RPM_CAP: "10",
        GEMINI_FLASH_LITE_TPM_CAP: "100000",
      },
    );
    expect(selection.provider).toBe("gemini");
    expect(selection.model.modelId).toBe("gemini-3.5-flash-lite");
    expect(selection.disclosure).toContain("improve Google products");
  });

  it("rejects Gemini when live account quota values are absent or exceed conservative research ceilings", () => {
    const access = { dataClassification: "public" as const, isAuthorizedInternalOwner: true, singleOwnerInternalDeployment: true };
    expect(() => createFreeProviderModelSelection("gemini-3.5-flash-lite", taskStepId, access, { GEMINI_API_KEY: "key", GEMINI_FREE_TIER_CONFIRMED: "true" }))
      .toThrow("GEMINI_FLASH_LITE_RPD_CAP");
    expect(() => createFreeProviderModelSelection("gemini-3.8-flash", taskStepId, access, {
      GEMINI_API_KEY: "key",
      GEMINI_FREE_TIER_CONFIRMED: "true",
      GEMINI_FLASH_RPD_CAP: "21",
      GEMINI_FLASH_RPM_CAP: "10",
      GEMINI_FLASH_TPM_CAP: "100000",
    })).toThrow("GEMINI_FLASH_RPD_CAP");
  });

  it("blocks Gemini and NVIDIA from sensitive source-code tasks", () => {
    const access = { dataClassification: "sensitive" as const, isAuthorizedInternalOwner: true, singleOwnerInternalDeployment: true };
    expect(() => createFreeProviderModelSelection("gemini-3.5-flash-lite", taskStepId, access, {}))
      .toThrow("prohibit confidential inputs");
    expect(() => createFreeProviderModelSelection("nvidia/nemotron-3.5-lightning-30b-a3b", taskStepId, access, {}))
      .toThrow("prohibit confidential inputs");
  });

  it("enforces NVIDIA's internal evaluation and single-owner gates", () => {
    const environment = { NVIDIA_API_KEY: "test-nvidia-key", NVIDIA_FREE_TRIAL_CONFIRMED: "true", NVIDIA_INTERNAL_EVALUATION_ENABLED: "true" };
    expect(() => createFreeProviderModelSelection(
      "nvidia/nemotron-3.5-lightning-30b-a3b",
      taskStepId,
      { dataClassification: "non-sensitive", isAuthorizedInternalOwner: false, singleOwnerInternalDeployment: true },
      environment,
    )).toThrow("single-owner internal evaluation");
    const selection = createFreeProviderModelSelection(
      "nvidia/nemotron-3.5-lightning-30b-a3b",
      taskStepId,
      { dataClassification: "non-sensitive", isAuthorizedInternalOwner: true, singleOwnerInternalDeployment: true },
      environment,
    );
    expect(selection.provider).toBe("nvidia-nim");
    expect(selection.disclosure).toContain("internal testing/evaluation only");
  });

  it("uses Cloudflare's direct account endpoint and UTC Neuron budget", () => {
    const selection = createFreeProviderModelSelection(
      "@cf/google/gemma-4-26b-a4b-it",
      taskStepId,
      { dataClassification: "public", isAuthorizedInternalOwner: false, singleOwnerInternalDeployment: false },
      { CLOUDFLARE_ACCOUNT_ID: cloudflareAccountId, CLOUDFLARE_API_TOKEN: "test-cloudflare-token", CLOUDFLARE_FREE_PLAN_CONFIRMED: "true" },
    );
    expect(selection.provider).toBe("cloudflare");
    expect(selection.model.modelId).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(selection.disclosure).toContain("10,000 Neurons/day");
  });

  it("rejects invalid task-step identities before creating a provider", () => {
    expect(() => createFreeProviderModelSelection(
      "@cf/google/gemma-4-26b-a4b-it",
      "short",
      { dataClassification: "public", isAuthorizedInternalOwner: false, singleOwnerInternalDeployment: false },
      { CLOUDFLARE_ACCOUNT_ID: cloudflareAccountId, CLOUDFLARE_API_TOKEN: "token", CLOUDFLARE_FREE_PLAN_CONFIRMED: "true" },
    )).toThrow("durable workflow task-step ID");
  });
});
