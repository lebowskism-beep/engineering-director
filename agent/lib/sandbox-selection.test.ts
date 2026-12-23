import { describe, expect, it } from "vitest";
import { resolveSessionSandboxProvider } from "./sandbox-selection.js";

describe("session sandbox provider selection", () => {
  it("defaults to the free local sandbox when unset", () => {
    expect(resolveSessionSandboxProvider(undefined, false)).toBe("local");
    expect(resolveSessionSandboxProvider("", true)).toBe("local");
  });

  it("requires explicit selection for Vercel and restricts it to the hosted runtime", () => {
    expect(resolveSessionSandboxProvider("vercel", true)).toBe("vercel");
    expect(() => resolveSessionSandboxProvider("vercel", false)).toThrow(/hosted Vercel runtime/);
  });

  it("selects Sprites only when explicitly configured", () => {
    expect(resolveSessionSandboxProvider("sprites", false)).toBe("sprites");
  });

  it("rejects unknown providers rather than falling back", () => {
    expect(() => resolveSessionSandboxProvider("docker", true)).toThrow(/not installed/);
  });
});
