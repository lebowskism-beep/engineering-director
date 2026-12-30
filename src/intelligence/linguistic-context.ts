/**
 * Conservative, deterministic linguistic cues for dialogue interpretation.
 *
 * This is a transparent feature layer, not a parser or a claim to understand
 * intent. It preserves ambiguity rather than inventing speaker goals.
 */
export type SpeechAct =
  | "request_action" | "information_question" | "yes_no_question"
  | "assertion" | "correction" | "confirmation" | "rejection"
  | "continuation" | "recall_request" | "comparison"
  | "greeting" | "gratitude" | "topic_shift" | "uncertain";

export interface LinguisticCue {
  speechAct: SpeechAct;
  hasNegation: boolean;
  hasConditional: boolean;
  hasHedge: boolean;
  hasContrast: boolean;
  hasTemporalReference: boolean;
  hasDeicticReference: boolean;
  register: "formal" | "informal" | "neutral";
  matchedCues: string[];
}

const patterns: Array<[SpeechAct, RegExp]> = [
  ["correction", /\b(actually|correction|that's not what i meant|not what i said|i meant|to clarify|rather than)\b/i],
  ["recall_request", /\b(remember|recall|last time|previously|what did we decide|where did we leave off|pick up where)\b/i],
  ["comparison", /\b(compare|comparison|versus|\bvs\b|difference between|which is better)\b/i],
  ["confirmation", /^(yes|yeah|yep|correct|exactly|that's right|agreed|sure)[.!\s]*$/i],
  ["rejection", /^(no|nope|not quite|disagree|that's wrong)[.!\s]*$/i],
  ["continuation", /^(keep going|continue|go on|proceed|carry on|next|next step|and then|go ahead)[.!\s]*$/i],
  ["greeting", /^(hi|hello|hey|good morning|good afternoon|good evening)[!.,\s]*$/i],
  ["gratitude", /^(thanks|thank you|much appreciated)[!.,\s]*$/i],
  ["topic_shift", /\b(new topic|unrelated question|changing subjects|switch topics)\b/i],
  ["request_action", /^(please\s+)?(build|create|write|draft|make|implement|fix|find|search|compare|explain|summarize|continue|keep going|apply|add|remove|update|show|tell me|help me)\b/i],
  ["information_question", /^(who|what|when|where|why|how|which|whose)\b/i],
  ["yes_no_question", /^(is|are|am|was|were|do|does|did|can|could|would|will|should|have|has|had)\b/i],
];

export function interpretLinguisticCues(input: string): LinguisticCue {
  const text = typeof input === "string" ? input.trim().slice(0, 2_000) : "";
  const matched = patterns.filter(([, pattern]) => pattern.test(text));
  const speechAct = matched[0]?.[0] ?? (text.endsWith("?") ? "information_question" : text ? "assertion" : "uncertain");
  const cues: string[] = [];
  const hasNegation = /\b(no|not|never|neither|without|cannot|can't|won't|don't|doesn't|didn't)\b/i.test(text);
  const hasConditional = /\b(if|unless|provided that|assuming|in case)\b/i.test(text);
  const hasHedge = /\b(maybe|perhaps|possibly|probably|i think|i believe|it seems|apparently|roughly|approximately)\b/i.test(text);
  const hasContrast = /\b(but|however|although|though|instead|whereas|rather)\b/i.test(text);
  const hasTemporalReference = /\b(before|after|earlier|later|today|yesterday|tomorrow|last time|next time|previously|currently|now)\b/i.test(text);
  const hasDeicticReference = /\b(this|that|these|those|it|they|them|there|here|the other one|same one)\b/i.test(text);
  if (hasNegation) cues.push("negation");
  if (hasConditional) cues.push("conditional");
  if (hasHedge) cues.push("hedging");
  if (hasContrast) cues.push("contrast");
  if (hasTemporalReference) cues.push("temporal_reference");
  if (hasDeicticReference) cues.push("deictic_reference");
  const register = /\b(therefore|furthermore|regarding| pursuant to|kindly|I would appreciate)\b/i.test(text)
    ? "formal"
    : /\b(gonna|wanna|kinda|y'all|yep|nope|gimme|gotta)\b/i.test(text) ? "informal" : "neutral";
  return { speechAct, hasNegation, hasConditional, hasHedge, hasContrast, hasTemporalReference, hasDeicticReference, register, matchedCues: cues };
}
