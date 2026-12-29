import { describe, expect, it } from "vitest";
import {
  classifySubjects,
  getSubjectNode,
  UNIVERSAL_SUBJECT_TAXONOMY,
  UNIVERSAL_SUBJECT_TAXONOMY_VERSION,
} from "./subject-taxonomy.js";

describe("universal subject taxonomy", () => {
  it("covers broad academic, professional, and practical domains", () => {
    const ids = new Set(UNIVERSAL_SUBJECT_TAXONOMY.map((node) => node.id));
    for (const id of [
      "natural-sciences", "formal-sciences", "engineering", "health-medicine",
      "social-sciences", "humanities", "law-governance", "business", "finance",
      "arts", "education", "environment", "agriculture-food", "geography-place",
      "communication-media", "security", "sports-recreation", "everyday-life",
      "religion-belief", "interdisciplinary",
    ]) expect(ids.has(id)).toBe(true);
    expect(UNIVERSAL_SUBJECT_TAXONOMY_VERSION).toMatch(/^\d{4}\.\d+$/);
  });

  it("includes discipline-level nodes with cross-domain parent relationships", () => {
    const computerScience = getSubjectNode("computer-science");
    const economics = getSubjectNode("economics");
    const psychology = getSubjectNode("psychology");
    const pragmatics = getSubjectNode("pragmatics-linguistics");
    const computational = getSubjectNode("computational-linguistics");
    expect(computerScience?.parentIds).toContain("engineering");
    expect(computerScience?.parentIds).toContain("formal-sciences");
    expect(economics?.parentIds).toContain("finance");
    expect(psychology?.parentIds).toContain("health-medicine");
    expect(pragmatics?.parentIds).toContain("languages-linguistics");
    expect(pragmatics?.parentIds).toContain("psychology");
    expect(computational?.parentIds).toContain("computer-science");
  });

  it("routes interdisciplinary queries to multiple relevant domains", () => {
    const result = classifySubjects(
      "Use statistics and computer science to analyze climate change and environmental policy."
    );
    const ids = new Set(result.map((item) => item.nodeId));
    expect(ids.has("formal-sciences")).toBe(true);
    expect(ids.has("environment")).toBe(true);
    expect(ids.has("law-governance")).toBe(true);
  });

  it("routes language questions into specialist linguistics branches", () => {
    const result = classifySubjects("Pragmatics, syntax, phonology, and sociolinguistics in natural language processing.");
    const ids = new Set(result.map((item) => item.nodeId));
    expect(ids.has("languages-linguistics")).toBe(true);
    expect(ids.has("pragmatics-linguistics")).toBe(true);
    expect(ids.has("syntax-linguistics")).toBe(true);
    expect(ids.has("computational-linguistics")).toBe(true);
  });

  it("is deterministic, bounded, and rejects invalid queries", () => {
    const query = "biology, medicine, and chemistry";
    expect(classifySubjects(query)).toEqual(classifySubjects(query));
    expect(classifySubjects(query, 2)).toHaveLength(2);
    expect(classifySubjects("", 5)).toEqual([]);
    expect(classifySubjects("x".repeat(10_001), 5)).toEqual([]);
    expect(classifySubjects(query, 0)).toEqual([]);
  });

  it("returns known nodes and rejects unknown identifiers", () => {
    expect(getSubjectNode("engineering")?.label).toBe("Engineering and technology");
    expect(getSubjectNode("not-a-domain")).toBeNull();
  });
});
