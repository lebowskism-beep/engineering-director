import { describe, expect, it } from "vitest";
import { interpretLinguisticCues } from "./linguistic-context.js";

describe("linguistic dialogue cues", () => {
  it("distinguishes requests, questions, corrections, and recall requests", () => {
    expect(interpretLinguisticCues("Build a source registry").speechAct).toBe("request_action");
    expect(interpretLinguisticCues("Why did we choose this?").speechAct).toBe("information_question");
    expect(interpretLinguisticCues("Actually, I meant the other branch").speechAct).toBe("correction");
    expect(interpretLinguisticCues("What did we decide last time?").speechAct).toBe("recall_request");
  });
  it("preserves negation, conditionality, hedging, contrast, and temporal cues", () => {
    const result = interpretLinguisticCues("Maybe don't deploy it unless CI passes, but review it tomorrow.");
    expect(result.hasNegation).toBe(true);
    expect(result.hasConditional).toBe(true);
    expect(result.hasHedge).toBe(true);
    expect(result.hasContrast).toBe(true);
    expect(result.hasTemporalReference).toBe(true);
    expect(result.hasDeicticReference).toBe(true);
  });
  it("does not invent an intent for ambiguous fragments", () => {
    expect(interpretLinguisticCues("that one").speechAct).toBe("assertion");
    expect(interpretLinguisticCues("").speechAct).toBe("uncertain");
  });
  it("recognizes explicit confirmation, rejection, and continuation", () => {
    expect(interpretLinguisticCues("Yes.").speechAct).toBe("confirmation");
    expect(interpretLinguisticCues("Nope").speechAct).toBe("rejection");
    expect(interpretLinguisticCues("Keep going").speechAct).toBe("continuation");
  });
});
