import { describe, expect, it, vi } from "vitest";
import type { AgentMarketProfile, AgentMarketTask } from "./agent-market.js";
import { rankAgentFallbacks, runAgentAuction } from "./agent-market.js";

const task: AgentMarketTask = {
  id: "task-1",
  role: "developer",
  modelPolicy: {
    requiredCapabilities: ["text", "coding"],
    billingClass: "free-only",
    privacyClass: "project-confidential",
  },
  budgetUsd: 1,
  maxDurationMs: 10_000,
};

function candidate(agentId: string, overrides: Partial<AgentMarketProfile> = {}): AgentMarketProfile {
  return {
    agentId,
    roles: ["developer"],
    capabilities: ["text", "coding"],
    capabilityProficiency: { text: 0.9, coding: 0.9 },
    billingClasses: ["free-only"],
    privacyClasses: ["project-confidential"],
    roleExpertise: { developer: 0.9 },
    successRateByRole: { developer: 0.95 },
    similarTasksCompletedByRole: { developer: 20 },
    baselineCostUsd: 0.2,
    baselineDurationMs: 2_000,
    available: true,
    ...overrides,
  };
}

describe("Agent Market", () => {
  it("filters agents that violate role, capability, billing, privacy, or budget constraints", () => {
    const candidates = [
      candidate("eligible"),
      candidate("wrong-role", { roles: ["researcher"] }),
      candidate("wrong-capability", { capabilities: ["text"] }),
      candidate("paid-only", { billingClasses: ["paid-approved"] }),
      candidate("wrong-privacy", { privacyClasses: ["public"] }),
      candidate("over-budget", { baselineCostUsd: 2 }),
    ];
    expect(rankAgentFallbacks(task, candidates).map((entry) => entry.bid.agentId)).toEqual(["eligible"]);
  });

  it("selects the strongest qualified bid, not the most expensive bid", async () => {
    const candidates = [candidate("expert"), candidate("novice", {
      roleExpertise: { developer: 0.2 },
      successRateByRole: { developer: 0.3 },
      similarTasksCompletedByRole: { developer: 1 },
    })];
    const result = await runAgentAuction(task, candidates, async (agent) => ({
      agentId: agent.agentId,
      estimatedCostUsd: agent.agentId === "expert" ? 0.8 : 0.1,
      estimatedDurationMs: 4_000,
      confidence: 0.9,
    }));
    expect(result.winner?.bid.agentId).toBe("expert");
    expect(result.selectionMethod).toBe("auction");
  });

  it("does not let unverified self-reported history influence reputation or confidence", async () => {
    const honest = candidate("honest", {
      successRateByRole: { developer: 0 },
      similarTasksCompletedByRole: { developer: 0 },
    });
    const inflated = candidate("inflated", {
      successRateByRole: { developer: 1 },
      similarTasksCompletedByRole: { developer: 1_000_000 },
    });
    const result = await runAgentAuction(task, [honest, inflated], async (agent) => ({
      agentId: agent.agentId,
      estimatedCostUsd: 0.2,
      estimatedDurationMs: 2_000,
      confidence: 0.8,
    }));
    const honestBid = result.rankedBids.find((entry) => entry.bid.agentId === "honest");
    const inflatedBid = result.rankedBids.find((entry) => entry.bid.agentId === "inflated");
    expect(honestBid).toBeDefined();
    expect(inflatedBid).toBeDefined();
    expect(honestBid?.breakdown.historicalPerformance).toBe(0);
    expect(inflatedBid?.breakdown.historicalPerformance).toBe(0);
    expect(honestBid?.breakdown.calibratedConfidence).toBe(0.8);
    expect(inflatedBid?.breakdown.calibratedConfidence).toBe(0.8);
    expect(honestBid?.score).toBe(inflatedBid?.score);
  });

  it("rejects bids that exceed the hard budget or deadline", async () => {
    const result = await runAgentAuction(task, [candidate("bad-bid")], async () => ({
      agentId: "bad-bid",
      estimatedCostUsd: 1.01,
      estimatedDurationMs: 1_000,
      confidence: 1,
    }));
    expect(result.winner?.bid.agentId).toBe("bad-bid");
    expect(result.selectionMethod).toBe("fallback");
  });

  it("uses deterministic fallback when all bidders fail", async () => {
    const result = await runAgentAuction(task, [candidate("fallback")], async () => {
      throw new Error("provider unavailable");
    });
    expect(result.selectionMethod).toBe("fallback");
    expect(result.winner?.bid.agentId).toBe("fallback");
    expect(result.winner?.bid.estimatedCostUsd).toBe(0.2);
  });

  it("stops waiting at the configured auction deadline", async () => {
    vi.useFakeTimers();
    try {
      const resultPromise = runAgentAuction(
        task,
        [candidate("slow")],
        () => new Promise<null>(() => undefined),
        { timeoutMs: 100 },
      );
      await vi.advanceTimersByTimeAsync(100);
      const result = await resultPromise;
      expect(result.timedOut).toBe(true);
      expect(result.selectionMethod).toBe("fallback");
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts bidders at the deadline and ignores bids that resolve afterward", async () => {
    vi.useFakeTimers();
    try {
      let resolveLate: ((value: {
        agentId: string;
        estimatedCostUsd: number;
        estimatedDurationMs: number;
        confidence: number;
      }) => void) | undefined;
      let receivedSignal: AbortSignal | undefined;
      const resultPromise = runAgentAuction(
        task,
        [candidate("late-bidder")],
        (_agent, _task, signal) => {
          receivedSignal = signal;
          return new Promise((resolve) => { resolveLate = resolve; });
        },
        { timeoutMs: 100 },
      );
      await vi.advanceTimersByTimeAsync(100);
      const result = await resultPromise;
      expect(result.timedOut).toBe(true);
      expect(receivedSignal?.aborted).toBe(true);
      expect(result.selectionMethod).toBe("fallback");
      resolveLate?.({
        agentId: "late-bidder",
        estimatedCostUsd: 0,
        estimatedDurationMs: 1,
        confidence: 1,
      });
      await Promise.resolve();
      expect(result.selectionMethod).toBe("fallback");
      expect(result.rankedBids[0]?.bid.estimatedCostUsd).toBe(0.2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps the candidate pool at five", async () => {
    const candidates = Array.from({ length: 8 }, (_, index) => candidate(`agent-${index}`));
    const result = await runAgentAuction(task, candidates, async (agent) => ({
      agentId: agent.agentId,
      estimatedCostUsd: 0.2,
      estimatedDurationMs: 2_000,
      confidence: 0.8,
    }));
    expect(result.invitedAgentIds).toHaveLength(5);
  });

  it("rejects duplicate agent identities rather than mixing registry profiles", async () => {
    const first = candidate("duplicate", {
      roleExpertise: { developer: 0.99 },
      baselineCostUsd: 0.1,
    });
    const second = candidate("duplicate", {
      roleExpertise: { developer: 0.1 },
      baselineCostUsd: 0.9,
    });
    const collector = vi.fn(async () => null);

    expect(rankAgentFallbacks(task, [first, second])).toEqual([]);
    const result = await runAgentAuction(task, [first, second], collector);
    expect(result.selectionMethod).toBe("no-eligible-agent");
    expect(result.invitedAgentIds).toEqual([]);
    expect(collector).not.toHaveBeenCalled();
  });

  it("returns no-eligible-agent without starting an auction", async () => {
    const collector = vi.fn();
    const result = await runAgentAuction(task, [candidate("wrong", { available: false })], collector);
    expect(result.selectionMethod).toBe("no-eligible-agent");
    expect(collector).not.toHaveBeenCalled();
  });

  it("rejects malformed bid confidence and invalid auction configuration", async () => {
    const result = await runAgentAuction(task, [candidate("invalid")], async () => ({
      agentId: "invalid",
      estimatedCostUsd: 0.1,
      estimatedDurationMs: 100,
      confidence: 2,
    }));
    expect(result.selectionMethod).toBe("fallback");
    await expect(runAgentAuction(task, [candidate("x")], async () => null, { timeoutMs: 50 }))
      .rejects.toThrow("timeout");
  });
});
