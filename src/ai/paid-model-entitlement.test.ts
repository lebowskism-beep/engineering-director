import { describe, expect, it } from "vitest";
import { hasActivePaidModelSubscription } from "./paid-model-entitlement.js";

describe("paid model entitlement", () => {
  it("fails closed until a verified subscription integration exists", () => {
    expect(hasActivePaidModelSubscription()).toBe(false);
  });
});
