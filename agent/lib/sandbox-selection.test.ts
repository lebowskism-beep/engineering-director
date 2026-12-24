import { describe, expect, it } from "vitest";
import { resolveSessionSandboxProvider } from "./sandbox-selection.js";

describe("session sandbox provider selection", () => {
  it("defaults to the free local sandbox outside Vercel", () => {
    expect(resolveSessionSandboxProvider(undefined, false)).toBe("local");
    expect(resolveSessionSandboxProvider("", false)).toBe("local");
  });

  it("fails closed on Vercel unless a provider is explicitly selected", () => {
    expect(() => resolveSessionSandboxProvider(undefined, true)).toThrow(/disabled by default/);
    expect(() => resolveSessionSandboxProvider("", true)).toThrow(/disabled by default/);
  });

  it("allows explicit free JustBash selection in both local and hosted runtimes", () => {
    expect(resolveSessionSandboxProvider("local", false)).toBe("local");
    expect(resolveSessionSandboxProvider("local", true)).toBe("local");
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
