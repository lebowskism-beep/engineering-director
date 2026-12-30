import { z } from "zod";

export const ProactiveSignalSchema = z.object({
  signalId: z.string().uuid(),
  tenantId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  source: z.enum([
    "run_completed",
    "run_blocked",
    "review_ready",
    "deadline_risk",
    "security_finding",
    "capability_candidate",
    "milestone",
    "user_requested_followup",
  ]),
  priority: z.enum(["normal", "high"]),
  dedupeKey: z.string().min(1).max(240),
  title: z.string().min(1).max(160),
  summary: z.string().min(1).max(2_000),
  suggestedAction: z.string().max(500).nullable(),
  confidence: z.number().min(0).max(1),
  createdAt: z.string().datetime({ offset: true }),
  evidenceReferences: z.array(z.string().min(1).max(240)).min(1).max(20),
}).strict();

export type ProactiveSignal = z.infer<typeof ProactiveSignalSchema>;

export const ProactivePreferencesSchema = z.object({
  enabled: z.boolean().default(false),
  inApp: z.boolean().default(true),
  email: z.boolean().default(false),
  push: z.boolean().default(false),
  timezone: z.string().min(1).max(64).refine((value) => {
    try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return true; }
    catch { return false; }
  }).default("UTC"),
  quietHours: z.object({
    enabled: z.boolean().default(false),
    startMinuteLocal: z.number().int().min(0).max(1439).default(22 * 60),
    endMinuteLocal: z.number().int().min(0).max(1439).default(7 * 60),
  }).strict().default({ enabled: false, startMinuteLocal: 22 * 60, endMinuteLocal: 7 * 60 }),
  maxPerRollingDay: z.number().int().min(1).max(12).default(3),
  minimumConfidence: z.number().min(0.5).max(1).default(0.8),
  minimumPriority: z.enum(["normal", "high"]).default("normal"),
}).strict();

export type ProactivePreferences = z.infer<typeof ProactivePreferencesSchema>;

export type ProactiveDeliveryDecision =
  | { deliver: true; reason: "eligible" }
  | { deliver: false; reason: "disabled" | "channel_disabled" | "quiet_hours" | "daily_limit" | "duplicate" | "low_confidence" | "priority_filtered" | "invalid_clock" | "invalid_signal_or_preferences" };

/** Returns whether a verified, evidence-backed signal may be surfaced in-app.
 * This is policy only: callers still own authentication, persistence, scheduling,
 * delivery, and transactional deduplication.
 */
export function evaluateProactiveDelivery(input: {
  signal: unknown;
  preferences: unknown;
  now: Date;
  localMinuteOfDay: number;
  deliveriesInRollingDay: number;
  lastDeliveredAt?: Date | null;
  duplicateAlreadyDelivered?: boolean;
}): ProactiveDeliveryDecision {
  const signal = ProactiveSignalSchema.safeParse(input.signal);
  const preferences = ProactivePreferencesSchema.safeParse(input.preferences);
  if (!signal.success || !preferences.success) {
    return { deliver: false, reason: "invalid_signal_or_preferences" };
  }
  if (!Number.isFinite(input.now.getTime()) ||
      !Number.isInteger(input.localMinuteOfDay) || input.localMinuteOfDay < 0 || input.localMinuteOfDay > 1439 ||
      !Number.isInteger(input.deliveriesInRollingDay) || input.deliveriesInRollingDay < 0) {
    return { deliver: false, reason: "invalid_clock" };
  }

  const policy = preferences.data;
  if (!policy.enabled) return { deliver: false, reason: "disabled" };
  if (!policy.inApp || policy.email || policy.push) return { deliver: false, reason: "channel_disabled" };
  if (signal.data.confidence < policy.minimumConfidence) return { deliver: false, reason: "low_confidence" };
  if (policy.minimumPriority === "high" && signal.data.priority !== "high") {
    return { deliver: false, reason: "priority_filtered" };
  }
  if (input.duplicateAlreadyDelivered) return { deliver: false, reason: "duplicate" };
  if (input.deliveriesInRollingDay >= policy.maxPerRollingDay) {
    return { deliver: false, reason: "daily_limit" };
  }
  if (policy.quietHours.enabled) {
    const { startMinuteLocal: start, endMinuteLocal: end } = policy.quietHours;
    const inQuietHours = start === end
      ? true
      : start < end
        ? input.localMinuteOfDay >= start && input.localMinuteOfDay < end
        : input.localMinuteOfDay >= start || input.localMinuteOfDay < end;
    if (inQuietHours) return { deliver: false, reason: "quiet_hours" };
  }
  if (input.lastDeliveredAt) {
    const elapsed = input.now.getTime() - input.lastDeliveredAt.getTime();
    if (!Number.isFinite(elapsed) || elapsed < 0) return { deliver: false, reason: "invalid_clock" };
    if (elapsed < 60 * 60_000) return { deliver: false, reason: "duplicate" };
  }
  return { deliver: true, reason: "eligible" };
}
