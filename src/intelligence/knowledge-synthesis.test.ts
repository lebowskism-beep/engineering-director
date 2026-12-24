import { describe, expect, it, vi } from "vitest";
import { createKnowledgeSnapshot, type KnowledgeSnapshot } from "./knowledge-snapshot.js";
import {
  runKnowledgeSynthesisAnalysis,
  type KnowledgeSnapshotAnalyzer,
} from "./knowledge-synthesis.js";

const snapshot = createKnowledgeSnapshot({
  snapshotId: "snapshot-analysis",
  tenantId: "tenant-1",
  projectId: "project-1",
  createdAt: "2026-12-24T12:00:00.000Z",
  records: [{
    id: "source-1",
    tenantId: "tenant-1",
    projectId: "project-1",
    kind: "test_evidence",
    observedAt: "2026-12-24T11:00:00.000Z",
    payload: { result: "passed" },
  }],
});

function proposal(overrides: Record<string, unknown> = {}) {
  return {
    id: "insight-1",
    tenantId: "tenant-1",
    projectId: "project-1",
    inputSnapshotId: "snapshot-analysis",
    claim: "The test evidence confirms the behavior.",
    evidence: [{
      kind: "test_backed",
      sourceId: "source-1",
      observedAt: "2026-12-24T11:00:00.000Z",
    }],
    confidence: 0.9,
    validation: "proposed",
    authorId: "analyzer-1",
    priorInsightIds: [],
    ...overrides,
  };
}

function analyzer(run: (input: {
  snapshot: Readonly<KnowledgeSnapshot>;
  signal: AbortSignal;
}) => Promise<unknown>): KnowledgeSnapshotAnalyzer {
  return {
    analyzerId: "analyzer-1",
    analyze: ({ snapshot: immutable, signal }) => run({ snapshot: immutable, signal }),
  };
}

describe("bounded Knowledge Synthesis analysis", () => {
  it("accepts scoped proposals while keeping them proposed", async () => {
    const result = await runKnowledgeSynthesisAnalysis(
      snapshot,
      analyzer(async () => [proposal()]),
    );
    expect(result.status).toBe("completed");
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].validation).toBe("proposed");
  });

  it("rejects cross-scope, ungrounded, future-dated, and spoofed proposals", async () => {
    const result = await runKnowledgeSynthesisAnalysis(snapshot, analyzer(async () => [
      proposal({ id: "foreign", tenantId: "tenant-2" }),
      proposal({ id: "missing-source", evidence: [{ kind: "test_backed", sourceId: "not-in-snapshot", observedAt: "2026-12-24T11:00:00.000Z" }] }),
      proposal({ id: "future", evidence: [{ kind: "test_backed", sourceId: "source-1", observedAt: "2026-12-25T00:00:00.000Z" }] }),
      proposal({ id: "spoof", authorId: "different-agent" }),
    ]));
    expect(result.proposals).toEqual([]);
    expect(result.errors).toHaveLength(4);
  });

  it("rejects duplicate proposal identities", async () => {
    const result = await runKnowledgeSynthesisAnalysis(snapshot, analyzer(async () => [
      proposal(),
      proposal(),
    ]));
    expect(result.proposals).toHaveLength(1);
    expect(result.errors).toContain("duplicate_insight_id_rejected:insight-1");
  });

  it("rejects oversized output and excessive proposal counts", async () => {
    const oversized = await runKnowledgeSynthesisAnalysis(
      snapshot,
      analyzer(async () => [proposal({ claim: "x".repeat(100) })]),
      { maxClaimCharacters: 50 },
    );
    expect(oversized.proposals).toEqual([]);
    expect(oversized.errors).toContain("invalid_or_out_of_scope_insight_rejected");

    const tooMany = await runKnowledgeSynthesisAnalysis(
      snapshot,
      analyzer(async () => [proposal(), proposal({ id: "insight-2" })]),
      { maxInsights: 1 },
    );
    expect(tooMany.status).toBe("rejected");
    expect(tooMany.errors).toContain("analyzer_insight_count_exceeded");
  });

  it("aborts an analyzer that exceeds its time budget", async () => {
    let observedSignal: AbortSignal | undefined;
    const result = await runKnowledgeSynthesisAnalysis(
      snapshot,
      analyzer(({ signal }) => {
        observedSignal = signal;
        return new Promise(() => undefined);
      }),
      { timeoutMs: 5 },
    );
    expect(result.status).toBe("timed_out");
    expect(observedSignal?.aborted).toBe(true);
  });

  it("does not invoke an analyzer for a corrupted snapshot", async () => {
    const run = vi.fn(async () => [proposal()]);
    const result = await runKnowledgeSynthesisAnalysis({
      ...snapshot,
      jsonl: snapshot.jsonl.replace("passed", "failed"),
    }, { analyzerId: "analyzer-1", analyze: run });
    expect(result.status).toBe("rejected");
    expect(run).not.toHaveBeenCalled();
  });

  it("passes an immutable snapshot and bounded adapter limits", async () => {
    let wasFrozen = false;
    const result = await runKnowledgeSynthesisAnalysis(snapshot, analyzer(async ({ snapshot: input }) => {
      wasFrozen = Object.isFrozen(input) && Object.isFrozen(input.manifest) &&
        Object.isFrozen(input.manifest.sourceRecordIds);
      return [];
    }), { timeoutMs: 100 });
    expect(result.status).toBe("completed");
    expect(wasFrozen).toBe(true);
  });
});
