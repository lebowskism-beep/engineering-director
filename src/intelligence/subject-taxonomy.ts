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
  { id: "environment", label: "Environment and sustainability", description: "Ecology, climate, conservation, and sustainability.", parentIds: [], aliases: ["environment", "environmental", "climate", "climate science", "ecology", "conservation", "sustainability"] },
  { id: "agriculture-food", label: "Agriculture and food systems", description: "Food production, nutrition systems, and agricultural sciences.", parentIds: [], aliases: ["agriculture", "farming", "food", "nutrition", "horticulture"] },
  { id: "geography-place", label: "Geography and places", description: "Earth's places, spatial systems, and human geography.", parentIds: [], aliases: ["geography", "places", "maps", "cartography", "urban planning"] },
  { id: "communication-media", label: "Communication and media", description: "Communication, journalism, publishing, and media systems.", parentIds: [], aliases: ["communication", "journalism", "media", "publishing", "public relations"] },
  { id: "security", label: "Security and safety", description: "Cyber, physical, operational, and public safety.", parentIds: [], aliases: ["security", "cybersecurity", "safety", "risk", "defense"] },
  { id: "sports-recreation", label: "Sports and recreation", description: "Sport, exercise, games, leisure, and recreation.", parentIds: [], aliases: ["sports", "sport", "fitness", "recreation", "games"] },
  { id: "everyday-life", label: "Everyday life and practical skills", description: "Personal, household, consumer, and practical knowledge.", parentIds: [], aliases: ["cooking", "home", "automotive", "travel", "relationships", "personal finance"] },
  { id: "religion-belief", label: "Religion and belief systems", description: "Religious traditions, theology, and comparative belief.", parentIds: [], aliases: ["religion", "theology", "spirituality", "belief"] },
  { id: "interdisciplinary", label: "Interdisciplinary studies", description: "Questions that require concepts or methods from multiple fields.", parentIds: [], aliases: ["interdisciplinary", "systems thinking", "complex systems"] },
];

const subdomains: SubjectNode[] = [
  { id: "physics", label: "Physics", description: "Matter, energy, motion, fields, and physical laws.", parentIds: ["natural-sciences"], aliases: ["physics", "quantum mechanics", "thermodynamics", "optics"] },
  { id: "chemistry", label: "Chemistry", description: "Composition, properties, and transformations of matter.", parentIds: ["natural-sciences"], aliases: ["chemistry", "organic chemistry", "biochemistry"] },
  { id: "biology", label: "Biology", description: "Living systems, organisms, and life processes.", parentIds: ["natural-sciences"], aliases: ["biology", "genetics", "evolution", "microbiology", "ecology"] },
  { id: "earth-space-science", label: "Earth and space sciences", description: "Earth systems, astronomy, planetary science, and space.", parentIds: ["natural-sciences", "geography-place"], aliases: ["astronomy", "astrophysics", "geology", "meteorology", "oceanography", "planetary science"] },
  { id: "mathematics", label: "Mathematics", description: "Pure and applied mathematical structures and methods.", parentIds: ["formal-sciences"], aliases: ["mathematics", "algebra", "calculus", "geometry", "number theory"] },
  { id: "statistics-data-science", label: "Statistics and data science", description: "Statistical inference, data analysis, and quantitative modeling.", parentIds: ["formal-sciences", "social-sciences"], aliases: ["statistics", "data science", "probability", "regression", "data analysis"] },
  { id: "computer-science", label: "Computer science", description: "Computation, algorithms, programming languages, and information systems.", parentIds: ["formal-sciences", "engineering"], aliases: ["computer science", "programming", "algorithms", "software engineering", "artificial intelligence", "machine learning"] },
  { id: "electrical-engineering", label: "Electrical engineering", description: "Circuits, electronics, signals, and electrical systems.", parentIds: ["engineering"], aliases: ["electrical engineering", "electronics", "circuits", "signal processing"] },
  { id: "mechanical-civil-engineering", label: "Mechanical and civil engineering", description: "Machines, structures, materials, and built infrastructure.", parentIds: ["engineering"], aliases: ["mechanical engineering", "civil engineering", "materials science", "structural engineering"] },
  { id: "clinical-medicine", label: "Clinical medicine", description: "Medical specialties, diagnosis, and treatment.", parentIds: ["health-medicine"], aliases: ["clinical medicine", "diagnosis", "treatment", "surgery", "medical specialties"] },
  { id: "public-health", label: "Public health", description: "Population health, epidemiology, and health systems.", parentIds: ["health-medicine", "social-sciences"], aliases: ["public health", "epidemiology", "health policy", "healthcare systems"] },
  { id: "psychology", label: "Psychology", description: "Cognition, behavior, emotion, and mental processes.", parentIds: ["social-sciences", "health-medicine"], aliases: ["psychology", "cognitive science", "behavioral science", "mental health"] },
  { id: "economics", label: "Economics", description: "Production, distribution, incentives, markets, and economic policy.", parentIds: ["social-sciences", "business", "finance"], aliases: ["economics", "macroeconomics", "microeconomics", "econometrics"] },
  { id: "politics-international-relations", label: "Politics and international relations", description: "Political systems, institutions, diplomacy, and international affairs.", parentIds: ["social-sciences", "law-governance"], aliases: ["political science", "international relations", "geopolitics", "diplomacy"] },
  { id: "sociology-anthropology", label: "Sociology and anthropology", description: "Social structures, cultures, communities, and human societies.", parentIds: ["social-sciences", "humanities"], aliases: ["sociology", "anthropology", "demography", "social theory"] },
  { id: "history", label: "History", description: "Past events, societies, sources, and historical interpretation.", parentIds: ["humanities"], aliases: ["history", "historiography", "archaeology"] },
  { id: "philosophy-ethics", label: "Philosophy and ethics", description: "Reasoning, knowledge, values, logic, and normative questions.", parentIds: ["humanities", "formal-sciences"], aliases: ["philosophy", "ethics", "epistemology", "metaphysics", "moral philosophy"] },
  { id: "languages-linguistics", label: "Languages and linguistics", description: "Human languages, language structure, translation, and communication.", parentIds: ["humanities", "communication-media"], aliases: ["linguistics", "translation", "language learning", "semantics", "syntax"] },
  { id: "legal-systems", label: "Legal systems", description: "Legal doctrine, procedure, jurisprudence, and comparative law.", parentIds: ["law-governance"], aliases: ["constitutional law", "criminal law", "civil law", "contract law", "jurisprudence"] },
  { id: "accounting-investment", label: "Accounting and investment", description: "Financial reporting, valuation, portfolio theory, and capital markets.", parentIds: ["finance", "business"], aliases: ["accounting", "portfolio management", "stock market", "capital markets", "valuation"] },
  { id: "visual-performing-arts", label: "Visual and performing arts", description: "Visual art, music, dance, theater, and performance.", parentIds: ["arts"], aliases: ["painting", "sculpture", "music theory", "dance", "theater", "visual arts"] },
  { id: "architecture-design", label: "Architecture and design", description: "Built environments, product design, and visual communication.", parentIds: ["arts", "engineering"], aliases: ["architecture", "graphic design", "industrial design", "ux design", "product design"] },
  { id: "agronomy-food-science", label: "Agronomy and food science", description: "Crop systems, soil, food production, and food technology.", parentIds: ["agriculture-food", "natural-sciences"], aliases: ["agronomy", "soil science", "food science", "plant science", "animal science"] },
  { id: "cybersecurity", label: "Cybersecurity", description: "Security of software, networks, data, and digital systems.", parentIds: ["security", "engineering"], aliases: ["cybersecurity", "network security", "application security", "cryptography", "incident response"] },
  { id: "transportation-logistics", label: "Transportation and logistics", description: "Mobility, supply chains, and movement of people and goods.", parentIds: ["engineering", "business", "geography-place"], aliases: ["transportation", "logistics", "supply chain", "aviation", "automotive"] },
  { id: "education-research", label: "Education research", description: "Learning theory, instructional design, and educational measurement.", parentIds: ["education", "social-sciences"], aliases: ["instructional design", "learning theory", "educational psychology", "assessment"] },
  { id: "phonetics", label: "Phonetics", description: "The physical production, transmission, and perception of speech sounds.", parentIds: ["languages-linguistics"], aliases: ["phonetics", "articulatory phonetics", "acoustic phonetics", "speech sounds"] },
  { id: "phonology", label: "Phonology", description: "Sound systems, contrast, syllables, stress, and prosody in languages.", parentIds: ["languages-linguistics"], aliases: ["phonology", "phoneme", "phonemes", "prosody", "intonation", "stress patterns"] },
  { id: "morphology-linguistics", label: "Linguistic morphology", description: "Word formation, inflection, derivation, and morpheme structure.", parentIds: ["languages-linguistics"], aliases: ["morphology", "morpheme", "morphemes", "inflection", "derivation", "word formation"] },
  { id: "syntax-linguistics", label: "Syntax", description: "Sentence structure, grammatical relations, and syntactic theory.", parentIds: ["languages-linguistics"], aliases: ["syntax", "grammatical structure", "dependency grammar", "constituency grammar", "word order"] },
  { id: "semantics-linguistics", label: "Linguistic semantics", description: "Lexical meaning, compositional meaning, reference, and formal semantics.", parentIds: ["languages-linguistics", "philosophy-ethics"], aliases: ["semantics", "lexical semantics", "formal semantics", "compositional semantics", "word meaning", "ambiguity"] },
  { id: "pragmatics-linguistics", label: "Pragmatics", description: "Speaker meaning, context, implicature, presupposition, and speech acts.", parentIds: ["languages-linguistics", "philosophy-ethics", "psychology"], aliases: ["pragmatics", "implicature", "presupposition", "speech acts", "deixis", "common ground"] },
  { id: "discourse-analysis", label: "Discourse and conversation analysis", description: "Meaning across turns, coherence, reference, repair, turn-taking, and interaction.", parentIds: ["languages-linguistics", "communication-media", "social-sciences"], aliases: ["discourse analysis", "conversation analysis", "discourse", "cohesion", "coherence", "coreference", "anaphora", "turn taking", "dialogue acts"] },
  { id: "sociolinguistics", label: "Sociolinguistics", description: "Language variation, dialect, register, identity, and social interaction.", parentIds: ["languages-linguistics", "social-sciences"], aliases: ["sociolinguistics", "dialect", "register", "code switching", "language variation", "sociolect"] },
  { id: "psycholinguistics", label: "Psycholinguistics", description: "Language processing, acquisition, production, comprehension, and cognition.", parentIds: ["languages-linguistics", "psychology"], aliases: ["psycholinguistics", "language processing", "language acquisition", "speech production", "sentence processing"] },
  { id: "computational-linguistics", label: "Computational linguistics", description: "Computational models and methods for language analysis and generation.", parentIds: ["languages-linguistics", "computer-science"], aliases: ["computational linguistics", "natural language processing", "nlp", "language models", "machine translation", "text mining"] },
  { id: "historical-linguistics", label: "Historical linguistics", description: "Language change, reconstruction, language families, and etymology.", parentIds: ["languages-linguistics", "history"], aliases: ["historical linguistics", "etymology", "language change", "comparative linguistics", "proto-language"] },
  { id: "linguistic-typology", label: "Linguistic typology", description: "Cross-linguistic comparison of structural patterns and universals.", parentIds: ["languages-linguistics"], aliases: ["linguistic typology", "language typology", "cross linguistic", "linguistic universals", "word order typology"] },
  { id: "corpus-linguistics", label: "Corpus linguistics", description: "Empirical study of language using structured text and speech corpora.", parentIds: ["languages-linguistics", "statistics-data-science"], aliases: ["corpus linguistics", "linguistic corpus", "concordance", "corpus annotation"] },
  { id: "lexicography", label: "Lexicography and lexical resources", description: "Dictionary design, lexical databases, word senses, and lexical relations.", parentIds: ["languages-linguistics", "communication-media"], aliases: ["lexicography", "dictionary making", "wordnet", "lexicon", "lexical database", "word senses"] },
  { id: "translation-studies", label: "Translation and interpreting studies", description: "Translation theory, interpreting, localization, and cross-language equivalence.", parentIds: ["languages-linguistics", "communication-media"], aliases: ["translation studies", "interpreting", "localization", "translation theory", "cross language"] },
  { id: "sign-linguistics", label: "Sign language linguistics", description: "Structure, grammar, acquisition, and use of signed languages.", parentIds: ["languages-linguistics"], aliases: ["sign language", "signed languages", "asl linguistics", "sign language grammar"] },
];

export const UNIVERSAL_SUBJECT_TAXONOMY_VERSION = "2026.3";
export const UNIVERSAL_SUBJECT_TAXONOMY: readonly SubjectNode[] = [...roots, ...subdomains];

const nodesById = new Map(UNIVERSAL_SUBJECT_TAXONOMY.map((node) => [node.id, node]));
const aliases = UNIVERSAL_SUBJECT_TAXONOMY.flatMap((node) =>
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
