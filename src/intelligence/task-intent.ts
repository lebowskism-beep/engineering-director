/**
 * Deterministic first-pass intent routing for user requests.
 *
 * This is a safety rail and routing hint, not a substitute for model
 * interpretation. The model must reconcile it with conversation context.
 */
export type TaskMode = "conversation" | "answer" | "research" | "build" | "action";
export type DeliverableKind =
  | "website"
  | "web_application"
  | "software"
  | "mobile_app"
  | "library"
  | "unknown";

export interface TaskIntent {
  mode: TaskMode;
  deliverable: DeliverableKind | null;
  confidence: "high" | "medium";
  explicitBuildRequest: boolean;
  reason: string;
}

const QUESTION_FIRST = /^(?:how|what|why|when|where|who|which|should|could|would|can|is|are|do|does|did)\b/i;
const EXPLANATION_CUES = /\b(?:how do i|how would i|how can i|explain|teach me|what would it take|should i|is it possible to)\b/i;
const BUILD_VERB = /\b(?:build|create|make|develop|implement|write|code|generate|produce)\b/i;
const WEBSITE = /\b(?:website|web site|web page|landing page|site)\b/i;
const WEB_APP = /\b(?:web app|web application|browser app|saas)\b/i;
const MOBILE_APP = /\b(?:mobile app|android app|ios app|iphone app|ipad app|phone app)\b/i;
const SOFTWARE = /\b(?:software|desktop app|desktop application|program|application|app)\b/i;
const LIBRARY = /\b(?:library|sdk|package|module|api)\b/i;
const ACTION = /\b(?:send|book|schedule|deploy|publish|delete|update|configure|run|execute|install|research|investigate|compare|find)\b/i;

export function classifyTaskIntent(message: string): TaskIntent {
  const text = message.trim();
  if (!text) {
    return { mode: "conversation", deliverable: null, confidence: "high", explicitBuildRequest: false, reason: "empty_message" };
  }

  const asksForExplanation = QUESTION_FIRST.test(text) || EXPLANATION_CUES.test(text);
  const hasBuildVerb = BUILD_VERB.test(text);
  const deliverable: DeliverableKind | null =
    MOBILE_APP.test(text) ? "mobile_app" :
    WEB_APP.test(text) ? "web_application" :
    WEBSITE.test(text) ? "website" :
    LIBRARY.test(text) ? "library" :
    SOFTWARE.test(text) ? "software" : null;

  // Questions about how to build are requests for explanation, not authorization
  // to create an artifact. Explicit imperatives remain build requests.
  const imperativeBuild = hasBuildVerb && !asksForExplanation &&
    /\b(?:build|create|make|develop|implement|write|code|generate|produce)\b/i.test(text);
  if (imperativeBuild && deliverable) {
    return {
      mode: "build",
      deliverable,
      confidence: "high",
      explicitBuildRequest: true,
      reason: "explicit_build_verb_and_deliverable",
    };
  }

  if (asksForExplanation) {
    return {
      mode: "answer",
      deliverable: null,
      confidence: "high",
      explicitBuildRequest: false,
      reason: "question_or_explanation_request",
    };
  }

  if (/\b(?:research|investigate|look into|find out|analyze|compare)\b/i.test(text)) {
    return { mode: "research", deliverable: null, confidence: "high", explicitBuildRequest: false, reason: "research_request" };
  }

  if (ACTION.test(text)) {
    return { mode: "action", deliverable: null, confidence: "medium", explicitBuildRequest: false, reason: "action_verb_detected" };
  }

  if (hasBuildVerb) {
    return {
      mode: "build",
      deliverable: "unknown",
      confidence: "medium",
      explicitBuildRequest: true,
      reason: "build_request_without_recognized_artifact",
    };
  }

  return {
    mode: "conversation",
    deliverable: null,
    confidence: "medium",
    explicitBuildRequest: false,
    reason: "no_explicit_action_or_build_request",
  };
}
