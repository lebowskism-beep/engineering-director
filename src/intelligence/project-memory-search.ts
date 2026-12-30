import type { ProjectMemoryRecord } from "./project-memory.js";

const STOP_WORDS = new Set([
  "about", "after", "again", "also", "and", "been", "before", "being", "between",
  "could", "does", "from", "have", "into", "just", "more", "most", "other",
  "should", "some", "such", "than", "that", "their", "them", "there",
  "these", "they", "this", "those", "through", "under", "very", "what",
  "when", "where", "which", "while", "with", "would", "your",
]);

function terms(value: string): string[] {
  return [...new Set(
    value.toLocaleLowerCase("en-US").match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? [],
  )].filter((term) => !STOP_WORDS.has(term));
}

const EVIDENCE_WEIGHT: Record<ProjectMemoryRecord["evidenceKind"], number> = {
  explicit_user: 1.3,
  test_backed: 1.2,
  execution_backed: 1.15,
  source_backed: 1.1,
  external: 1,
  inferred: 0.65,
};

const KIND_WEIGHT: Record<ProjectMemoryRecord["kind"], number> = {
  user_constraint: 1.25,
  architecture_decision: 1.15,
  convention: 1.1,
  operational_knowledge: 1.05,
  project_fact: 1,
  work_history: 0.95,
  hypothesis: 0.6,
};

export interface RankedProjectMemory {
  record: ProjectMemoryRecord;
  score: number;
}

/**
 * Small, deterministic lexical retrieval for bounded workspace memory.
 * This is intentionally not described as semantic search or an embedding model.
 */
export function rankProjectMemory(
  records: readonly ProjectMemoryRecord[],
  query: string,
  limit = 8,
): RankedProjectMemory[] {
  if (
    typeof query !== "string" ||
    query.trim().length < 2 ||
    query.length > 1_000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 20
  ) return [];

  const queryTerms = terms(query);
  if (queryTerms.length === 0) return [];

  const now = Date.now();

  return records.flatMap((record) => {
    const contentTerms = new Set(terms(record.content));
    const sourceTerms = new Set(terms(record.sourceId));
    const matched = queryTerms.filter((term) =>
      contentTerms.has(term) || sourceTerms.has(term),
    );
    if (matched.length === 0) return [];

    const coverage = matched.length / queryTerms.length;
    const density = matched.length / Math.max(1, Math.sqrt(contentTerms.size));
    const phraseBonus = record.content.toLocaleLowerCase("en-US").includes(
      query.trim().toLocaleLowerCase("en-US"),
    ) ? 0.35 : 0;
    const recencyDays = Math.max(
      0,
      (now - Date.parse(record.observedAt)) / 86_400_000,
    );
    const recencyWeight = Number.isFinite(recencyDays)
      ? 1 / (1 + recencyDays / 180)
      : 0.8;
    const score =
      (coverage * 0.7 + Math.min(density, 1) * 0.3 + phraseBonus) *
      EVIDENCE_WEIGHT[record.evidenceKind] *
      KIND_WEIGHT[record.kind] *
      recencyWeight;

    return [{ record, score }];
  }).sort((a, b) =>
    b.score - a.score ||
    Date.parse(b.record.observedAt) - Date.parse(a.record.observedAt) ||
    a.record.id.localeCompare(b.record.id)
  ).slice(0, limit);
}
