import { describe, expect, it } from "vitest";
import { resolveSelfRepairAuthorization } from "./self-repair-authorization.js";

const base = {
  sessionId: "session-1",
  actorId: "tenant-1:user-1",
  resourceScope: "workspace:workspace-1",
  userTurnCount: 12,
  now: 1_000,
};

describe("reported-defect self-repair authorization", () => {
  it("grants a bounded repair for a concrete defect report", () => {
    const result = resolveSelfRepairAuthorization({
      ...base,
      report: "Your chat history disappears after refresh. That's broken.",
    });
    expect(result.allowed).toBe(true);
    expect(result.grant).toMatchObject({
      actorId: base.actorId,
      sessionId: base.sessionId,
      resourceScope: base.resourceScope,
      actions: ["modify_workspace_files", "run_tests"],
      expiresAt: 1_000 + 30 * 60 * 1_000,
    });
  });

  it.each([
    "I have an idea for a better chat history feature.",
    "What if the login page had a different layout?",
    "I like the new design.",
    "Never mind, the button is broken.",
    "Just curious, why does this sometimes fail?",
    "Build me a website.",
  ])("does not grant repair authority for non-defect input: %s", (report) => {
    expect(resolveSelfRepairAuthorization({ ...base, report })).toMatchObject({
      allowed: false,
      grant: null,
      reason: "not_a_concrete_defect_report",
    });
  });

  it("binds distinct reports and user turns to distinct task identities", () => {
    const first = resolveSelfRepairAuthorization({
      ...base,
      report: "The mobile chat button is broken.",
    }).grant;
    const second = resolveSelfRepairAuthorization({
      ...base,
      userTurnCount: 13,
      report: "The mobile chat button is broken.",
    }).grant;
    expect(first?.taskId).not.toBe(second?.taskId);
  });

  it("does not authorize empty, oversized, or unrelated reports", () => {
    expect(resolveSelfRepairAuthorization({ ...base, report: "" }).allowed).toBe(false);
    expect(resolveSelfRepairAuthorization({ ...base, report: "x".repeat(4_001) }).allowed).toBe(false);
    expect(resolveSelfRepairAuthorization({
      ...base,
      report: "The weather forecast is wrong.",
    }).allowed).toBe(false);
  });
});
