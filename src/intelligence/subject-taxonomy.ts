/**
 * Broad, extensible subject taxonomy for routing and organizing knowledge.
 *
 * This is an index, not an encyclopedia and not a claim of exhaustive coverage.
 * Nodes can have multiple parents so interdisciplinary concepts are not forced
 * into one branch. Content claims must remain linked to source evidence.
 */
export interface SubjectNode {
  id: string;
  label: string;
  description: string;
  parentIds: readonly string[];
  aliases: readonly string[];
}

const roots: SubjectNode[] = [
  { id: "natural-sciences", label: "Natural sciences", description: "Empirical study of the natural world.", parentIds: [], aliases: ["science", "physics", "chemistry", "biology", "astronomy", "geology"] },
  { id: "formal-sciences", label: "Formal sciences", description: "Abstract systems, logic, mathematics, and computation.", parentIds: [], aliases: ["mathematics", "math", "logic", "statistics", "computer science"] },
  { id: "engineering", label: "Engineering and technology", description: "Design and operation of technical systems.", parentIds: [], aliases: ["engineering", "technology", "software", "hardware", "robotics"] },
  { id: "health-medicine", label: "Health and medicine", description: "Human health, clinical practice, and biomedical care.", parentIds: [], aliases: ["medicine", "medical", "health", "clinical", "pharmacy", "nursing"] },
  { id: "social-sciences", label: "Social sciences", description: "Individuals, groups, institutions, and societies.", parentIds: [], aliases: ["psychology", "sociology", "economics", "political science", "anthropology"] },
  { id: "humanities", label: "Humanities", description: "Human thought, history, culture, language, and interpretation.", parentIds: [], aliases: ["history", "philosophy", "literature", "linguistics", "classics"] },
  { id: "law-governance", label: "Law and governance", description: "Legal systems, public institutions, regulation, and policy.", parentIds: [], aliases: ["law", "legal", "governance", "policy", "regulation"] },
  { id: "business", label: "Business and management", description: "Organizations, operations, markets, and strategy.", parentIds: [], aliases: ["business", "management", "marketing", "operations", "entrepreneurship"] },
  { id: "finance", label: "Finance and accounting", description: "Capital, financial systems, accounting, and risk.", parentIds: [], aliases: ["finance", "investing", "banking", "accounting", "tax"] },
  { id: "arts", label: "Arts and design", description: "Visual, performing, applied, and digital creative practice.", parentIds: [], aliases: ["art", "design", "music", "film", "theater", "photography", "architecture"] },
  { id: "education", label: "Education and learning", description: "Teaching, learning sciences, training, and assessment.", parentIds: [], aliases: ["education", "teaching", "learning", "pedagogy", "curriculum"] },
  { id: "environment", label: "Environment and sustainability", description: "Ecology, climate, conservation, and sustainability.", parentIds: [], aliases: ["environment", "climate", "ecology", "conservation", "sustainability"] },
  { id: "agriculture-food", label: "Agriculture and food systems", description: "Food production, nutrition systems, and agricultural sciences.", parentIds: [], aliases: ["agriculture", "farming", "food", "nutrition", "horticulture"] },
  { id: "geography-place", label: "Geography and places", description: "Earth's places, spatial systems, and human geography.", parentIds: [], aliases: ["geography", "places", "maps", "cartography", "urban planning"] },
  { id: "communication-media", label: "Communication and media", description: "Communication, journalism, publishing, and media systems.", parentIds: [], aliases: ["communication", "journalism", "media", "publishing", "public relations"] },
  { id: "security", label: "Security and safety", description: "Cyber, physical, operational, and public safety.", parentIds: [], aliases: ["security", "cybersecurity", "safety", "risk", "defense"] },
  { id: "sports-recreation", label: "Sports and recreation", description: "Sport, exercise, games, leisure, and recreation.", parentIds: [], aliases: ["sports", "sport", "fitness", "recreation", "games"] },
  { id: "everyday-life", label: "Everyday life and practical skills", description: "Personal, household, consumer, and practical knowledge.", parentIds: [], aliases: ["cooking", "home", "automotive", "travel", "relationships", "personal finance"] },
  { id: "religion-belief", label: "Religion and belief systems", description: "Religious traditions, theology, and comparative belief.", parentIds: [], aliases: ["religion", "theology", "spirituality", "belief"] },
  { id: "interdisciplinary", label: "Interdisciplinary studies", description: "Questions that require concepts or methods from multiple fields.", parentIds: [], aliases: ["interdisciplinary", "systems thinking", "complex systems"] },
];

export const UNIVERSAL_SUBJECT_TAXONOMY_VERSION = "2026.1";
export const UNIVERSAL_SUBJECT_TAXONOMY: readonly SubjectNode[] = roots;

const nodesById = new Map(roots.map((node) => [node.id, node]));
const aliases = roots.flatMap((node) =>
  [node.label, ...node.aliases].map((alias) => ({ node, normalized: normalize(alias) })),
);

function normalize(value: string): string {
  return value.toLocaleLowerCase("en-US").normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export interface SubjectClassification {
  nodeId: string;
  label: string;
  score: number;
  matchedTerms: string[];
}

/**
 * Conservative lexical subject routing. It returns multiple domains when the
 * query genuinely contains multiple domain signals; it does not infer expertise.
 */
export function classifySubjects(query: string, limit = 5): SubjectClassification[] {
  if (typeof query !== "string" || query.trim().length === 0 ||
      query.length > 10_000 || !Number.isInteger(limit) || limit < 1 || limit > 20) return [];
  const normalizedQuery = ` ${normalize(query)} `;
  const scores = new Map<string, Set<string>>();
  for (const item of aliases) {
    if (!item.normalized || !normalizedQuery.includes(` ${item.normalized} `)) continue;
    const terms = scores.get(item.node.id) ?? new Set<string>();
    terms.add(item.normalized);
    scores.set(item.node.id, terms);
  }
  return [...scores.entries()]
    .map(([nodeId, terms]) => {
      const node = nodesById.get(nodeId)!;
      return {
        nodeId,
        label: node.label,
        score: Number([...terms].reduce((sum, term) => sum + Math.min(term.length / 12, 1), 0).toFixed(3)),
        matchedTerms: [...terms].sort(),
      };
    })
    .sort((a, b) => b.score - a.score || a.nodeId.localeCompare(b.nodeId))
    .slice(0, limit);
}

export function getSubjectNode(nodeId: string): SubjectNode | null {
  return nodesById.get(nodeId) ?? null;
}
