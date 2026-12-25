import { describe, expect, it } from "vitest";
import { getProviderPoolRouteOrder, selectProviderPoolRoute, type ProviderPoolCandidate } from "./provider-pool.js";

const candidates: ProviderPoolCandidate[] = [
  { provider: "nvidia-nim", modelId: "nvidia/nemotron-3.5-lightning-30b-a3b", availability: "ready", internalEvaluationOnly: true, supportsToolCalling: true },
  { provider: "gemini", modelId: "gemini-3.5-flash-lite", availability: "ready", dataUseDisclosure: "provider-product-improvement", supportsToolCalling: true },
  { provider: "groq", modelId: "openai/gpt-oss-120b", availability: "ready", supportsToolCalling: true },
  { provider: "cloudflare", modelId: "@cf/meta/llama-3.2-1b-instruct", availability: "ready", supportsToolCalling: false },
];

describe("provider pool policy", () => {
  it("prioritizes Nemotron for reasoning only in single-owner internal evaluation", () => {
    const result = selectProviderPoolRoute({
      tier: "reasoning",
      dataClassification: "non-sensitive",
      isAuthorizedInternalOwner: true,
      singleOwnerInternalDeployment: true,
      candidates,
    });
    expect(result.provider).toBe("nvidia-nim");
    expect(result.disclosure).toContain("internal testing/evaluation only");
  });

  it("removes trial-only NVIDIA immediately when deployment is not single-owner", () => {
    const result = selectProviderPoolRoute({
      tier: "reasoning",
      dataClassification: "non-sensitive",
      isAuthorizedInternalOwner: true,
      singleOwnerInternalDeployment: false,
      candidates,
    });
    expect(result.provider).toBe("gemini");
  });

  it("never sends sensitive data to Gemini or NVIDIA trial endpoints", () => {
    const result = selectProviderPoolRoute({
      tier: "reasoning",
      dataClassification: "sensitive",
      isAuthorizedInternalOwner: true,
      singleOwnerInternalDeployment: true,
      candidates,
    });
    expect(result.provider).toBe("groq");
  });

  it("falls through only after an explicit provider exhaustion or unavailability", () => {
    const result = selectProviderPoolRoute({
      tier: "compact",
      dataClassification: "public",
      isAuthorizedInternalOwner: false,
      singleOwnerInternalDeployment: false,
      candidates: candidates.map((item) => item.provider === "groq" ? { ...item, availability: "quota-exhausted" } : item),
    });
    expect(result.provider).toBe("gemini");
    expect(result.disclosure).toContain("improve Google products");
  });

  it("stops cleanly when all candidates are disabled or ineligible", () => {
    expect(() => selectProviderPoolRoute({
      tier: "reasoning",
      dataClassification: "sensitive",
      isAuthorizedInternalOwner: false,
      singleOwnerInternalDeployment: false,
      candidates: candidates.map((item) => ({ ...item, availability: "disabled" as const })),
    })).toThrow("Work is preserved");
  });

  it("does not select a small model without tool support for an agentic tool task", () => {
    const result = selectProviderPoolRoute({
      tier: "small",
      dataClassification: "public",
      isAuthorizedInternalOwner: false,
      singleOwnerInternalDeployment: false,
      requiresToolCalling: true,
      candidates,
    });
    expect(result.provider).toBe("groq");
  });

  it("keeps provider priority explicit and testable", () => {
    expect(getProviderPoolRouteOrder("reasoning")).toEqual(["nvidia-nim", "gemini", "groq", "cloudflare"]);
    expect(getProviderPoolRouteOrder("workhorse")).toEqual(["gemini", "groq", "cloudflare", "nvidia-nim"]);
    expect(getProviderPoolRouteOrder("compact")).toEqual(["groq", "gemini", "cloudflare", "nvidia-nim"]);
    expect(getProviderPoolRouteOrder("small")).toEqual(["cloudflare", "groq", "gemini", "nvidia-nim"]);
  });
});
