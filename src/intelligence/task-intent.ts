/**
 * Conservative first-pass intent routing for user requests.
 *
 * Build authorization is intentionally narrow: mentioning a build verb or
 * artifact is never sufficient. Only an explicit directive/request is routed
 * to build. The model must still reconcile this hint with conversation context.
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

const QUESTION_OR_EXPLORATION = /^(?:how|what|why|when|where|who|which|should|is|are|do|does|did)\b|\b(?:how do i|how would i|how can i|what if|what would it take|should i|is it possible to)\b/i;
const BUILD_VERB = /\b(?:build|create|make|develop|implement|write|code|generate|produce)\b/i;
const WEBSITE = /\b(?:website|web site|web page|landing page|site)\b/i;
const WEB_APP = /\b(?:web app|web application|browser app|saas)\b/i;
const MOBILE_APP = /\b(?:mobile app|android app|ios app|iphone app|ipad app|phone app)\b/i;
const SOFTWARE = /\b(?:software|desktop app|desktop application|program|application|app)\b/i;
const LIBRARY = /\b(?:library|sdk|package|module|api)\b/i;

const EXPLICIT_BUILD_DIRECTIVE =
  /^(?:(?:please|kindly)\s+)?(?:build|create|make|develop|implement|write|code|generate|produce)\b/i;
const EXPLICIT_BUILD_POLITE_REQUEST =
  /^(?:(?:please|kindly)\s+)?(?:can|could|would|will)\s+you\s+(?:(?:please|kindly)\s+)?(?:build|create|make|develop|implement|write|code|generate|produce)\b/i;
const EXPLICIT_BUILD_COMMITMENT =
  /^(?:let(?:'|’)s|i want you to|i need you to|i(?:'|’)d like you to|i would like you to)\s+(?:build|create|make|develop|implement|write|code|generate|produce)\b/i;
const EXPLICIT_BUILD_GO_AHEAD =
  /^(?:please\s+)?go ahead and\s+(?:build|create|make|develop|implement|write|code|generate|produce)\b/i;
const EXPLICIT_BUILD_TRANSFORMATION =
  /^(?:let(?:'|’)s|let us)\s+(?:turn|transform|convert)\s+(?:this|that|it|the idea|that idea|this idea)\s+into\s+(?:a|an)\b/i;

export function classifyTaskIntent(message: string): TaskIntent {
  const text = message.trim();
  const conversation = (reason: string): TaskIntent => ({
    mode: "conversation",
    deliverable: null,
    confidence: "high",
    explicitBuildRequest: false,
    reason,
  });

  if (!text) return conversation("empty_message");

  const deliverable: DeliverableKind | null =
    MOBILE_APP.test(text) ? "mobile_app" :
    WEB_APP.test(text) ? "web_application" :
    WEBSITE.test(text) ? "website" :
    LIBRARY.test(text) ? "library" :
    SOFTWARE.test(text) ? "software" : null;

  // Do not interpret a hypothetical, explanation, or ordinary mention as consent.
  const explicitBuild =
    EXPLICIT_BUILD_DIRECTIVE.test(text) ||
    EXPLICIT_BUILD_POLITE_REQUEST.test(text) ||
    EXPLICIT_BUILD_COMMITMENT.test(text) ||
    EXPLICIT_BUILD_GO_AHEAD.test(text) ||
    EXPLICIT_BUILD_TRANSFORMATION.test(text);

  if (explicitBuild) {
    return {
      mode: "build",
      deliverable: deliverable ?? "unknown",
      confidence: "high",
      explicitBuildRequest: true,
      reason: "explicit_build_directive",
    };
  }

  if (/\\b(?:i have an idea|i was thinking|imagine if)\\b/i.test(text)) {
    return conversation("exploratory_idea_without_build_authorization");
  }

  if (QUESTION_OR_EXPLORATION.test(text)) {
    return {
      mode: "answer",
      deliverable: null,
      confidence: "high",
      explicitBuildRequest: false,
      reason: "question_or_exploration_without_build_authorization",
    };
  }

  if (/\b(?:research|investigate|look into|find out|analyze|compare)\b/i.test(text)) {
    return {
      mode: "research",
      deliverable: null,
      confidence: "high",
      explicitBuildRequest: false,
      reason: "research_request",
    };
  }

  // No build is inferred from a bare verb, artifact mention, or vague enthusiasm.
  return conversation("no_explicit_build_or_action_authorization");
}
