import { describe, expect, it } from "vitest";
import {
  evaluateProactiveDelivery,
  ProactivePreferencesSchema,
  ProactiveSignalSchema,
} from "./proactive-contact-policy.js";

const signal = {
  signalId: "11111111-1111-4111-8111-111111111111",
  tenantId: "22222222-2222-4222-8222-222222222222",
  workspaceId: "33333333-3333-4333-8333-333333333333",
  source: "run_blocked",
  priority: "high",
  dedupeKey: "run:123:blocked",
  title: "A project is blocked",
  summary: "The test runner cannot reach the local database.",
  suggestedAction: "Review the database service configuration.",
  confidence: 0.96,
  createdAt: "2026-12-30T12:00:00.000Z",
  evidenceReferences: ["run:123", "job:456"],
};

const preferences = {
  enabled: true,
  inApp: true,
  email: false,
  push: false,
  quietHours: { enabled: false, startMinuteLocal: 22 * 60, endMinuteLocal: 7 * 60 },
  maxPerRollingDay: 3,
  minimumConfidence: 0.8,
  minimumPriority: "normal",
};

function evaluate(overrides: Record<string, unknown> = {}) {
  return evaluateProactiveDelivery({
    signal,
    preferences,
    now: new Date("2026-12-30T12:00:00.000Z"),
    localMinuteOfDay: 720,
    deliveriesInRollingDay: 0,
    ...overrides,
  });
}

describe("proactive contact policy", () => {
  it("accepts a verified signal when the user opted in", () => {
    expect(evaluate()).toEqual({ deliver: true, reason: "eligible" });
  });

  it("defaults proactive contact to disabled", () => {
    const parsed = ProactivePreferencesSchema.parse({});
    expect(parsed.enabled).toBe(false);
    expect(evaluate({ preferences: parsed })).toEqual({ deliver: false, reason: "disabled" });
  });

  it("rejects malformed or evidence-free signal payloads", () => {
    expect(ProactiveSignalSchema.safeParse({ ...signal, evidenceReferences: [] }).success).toBe(false);
    expect(ProactiveSignalSchema.safeParse({ ...signal, confidence: 1.5 }).success).toBe(false);
    expect(evaluate({ signal: { ...signal, title: "" } })).toEqual({ deliver: false, reason: "invalid_signal_or_preferences" });
  });

  it("validates and defaults the quiet-hours timezone", () => {
    expect(ProactivePreferencesSchema.parse({}).timezone).toBe("UTC");
    expect(ProactivePreferencesSchema.safeParse({ timezone: "Mars/Olympus" }).success).toBe(false);
    expect(ProactivePreferencesSchema.safeParse({ timezone: "America/Chicago" }).success).toBe(true);
  });

  it("enforces daily caps and quiet hours across midnight", () => {
    expect(evaluate({ deliveriesInRollingDay: 3 })).toEqual({ deliver: false, reason: "daily_limit" });
    expect(evaluate({ localMinuteOfDay: 23 * 60 })).toEqual({ deliver: false, reason: "quiet_hours" });
    expect(evaluate({ localMinuteOfDay: 6 * 60 })).toEqual({ deliver: false, reason: "quiet_hours" });
  });

  it("enforces duplicate suppression and a minimum confidence", () => {
    expect(evaluate({ duplicateAlreadyDelivered: true })).toEqual({ deliver: false, reason: "duplicate" });
    expect(evaluate({ signal: { ...signal, confidence: 0.6 } })).toEqual({ deliver: false, reason: "low_confidence" });
    expect(evaluate({ lastDeliveredAt: new Date("2026-12-30T11:30:00.000Z") })).toEqual({ deliver: false, reason: "duplicate" });
  });

  it("does not permit outbound channels through the in-app policy", () => {
    expect(evaluate({ preferences: { ...preferences, email: true } })).toEqual({ deliver: false, reason: "channel_disabled" });
    expect(evaluate({ preferences: { ...preferences, push: true } })).toEqual({ deliver: false, reason: "channel_disabled" });
  });

  it("rejects invalid clocks and future last-delivery timestamps", () => {
    expect(evaluate({ localMinuteOfDay: 1440 })).toEqual({ deliver: false, reason: "invalid_clock" });
    expect(evaluate({ lastDeliveredAt: new Date("2026-12-30T12:30:00.000Z") })).toEqual({ deliver: false, reason: "invalid_clock" });
  });
});
