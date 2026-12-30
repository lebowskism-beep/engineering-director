import { describe, expect, it } from "vitest";
import {
  ALLOW_METERED_EXECUTION,
  assertMeteredExecutionAllowed,
  denyMeteredExecution,
} from "./spend-policy.js";

describe("zero-spend execution policy", () => {
  it("keeps metered execution disabled", () => {
    expect(ALLOW_METERED_EXECUTION).toBe(false);
  });

  it("returns an explicit denial for metered providers", () => {
    expect(denyMeteredExecution("Vercel Sandbox")).toMatchObject({
      type: "denied",
      reason: expect.stringContaining("zero-spend policy"),
    });
  });

  it("blocks direct execution even if a tool is invoked outside its approval UI", () => {
    expect(() => assertMeteredExecutionAllowed("OpenCode/Qwen"))
      .toThrow(/zero-spend policy/);
  });
});
