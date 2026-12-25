import { describe, expect, it } from "vitest";
import type { AgentMarketTask } from "./agent-market.js";
import {
  getRegisteredSpecialistProfiles,
  resolveRegisteredSpecialists,
} from "./specialist-registry.js";

function task(overrides: Partial<AgentMarketTask> = {}): AgentMarketTask {
  return {
    id: "task-1",
    role: "architect",
    budgetUsd: 0,
    maxDurationMs: 10_000,
    modelPolicy: {
      requiredCapabilities: ["text"],
      billingClass: "free-only",
      privacyClass: "project-confidential",
    },
    ...overrides,
  };
}

describe("registered specialist registry", () => {
  it("resolves only the implemented Architect for architecture tasks", () => {
    const result = resolveRegisteredSpecialists(task());
    expect(result.reason).toBe("eligible");
    expect(result.eligible.map((profile) => profile.agentId)).toEqual(["architect"]);
  });

  it("maps QA Reviewer only to independent review, not test execution", () => {
    const result = resolveRegisteredSpecialists(task({ role: "independent-reviewer" }));
    expect(result.eligible.map((profile) => profile.agentId)).toEqual(["qa-reviewer"]);
    expect(resolveRegisteredSpecialists(task({ role: "test-engineer" })).reason)
      .toBe("role_not_registered");
  });

  it("fails closed for roles without an implemented specialist", () => {
    const result = resolveRegisteredSpecialists(task({ role: "developer" }));
    expect(result).toEqual({
      eligible: [],
      unsupportedRole: true,
      reason: "role_not_registered",
    });
  });

  it("does not relax paid, sensitive, or capability policy to find a match", () => {
    expect(resolveRegisteredSpecialists(task({
      modelPolicy: {
        requiredCapabilities: ["text"],
        billingClass: "paid-approved",
        privacyClass: "project-confidential",
      },
    })).reason).toBe("policy_no_match");

    expect(resolveRegisteredSpecialists(task({
      modelPolicy: {
        requiredCapabilities: ["text"],
        billingClass: "free-only",
        privacyClass: "sensitive",
      },
    })).reason).toBe("policy_no_match");

    expect(resolveRegisteredSpecialists(task({
      modelPolicy: {
        requiredCapabilities: ["text", "coding"],
        billingClass: "free-only",
        privacyClass: "project-confidential",
      },
    })).reason).toBe("policy_no_match");
  });

  it("keeps registered agents analysis-only and returns defensive copies", () => {
    const profiles = getRegisteredSpecialistProfiles();
    expect(profiles).toHaveLength(2);
    for (const profile of profiles) {
      expect(profile.billingClasses).toEqual(["free-only"]);
      expect(profile.capabilities).toEqual(["text"]);
      expect(profile.baselineCostUsd).toBe(0);
    }

    profiles[0]!.roles.push("developer");
    expect(getRegisteredSpecialistProfiles()[0]!.roles).toEqual(["architect"]);
  });
});
