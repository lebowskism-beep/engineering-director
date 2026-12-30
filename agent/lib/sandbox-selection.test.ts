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

  it("blocks metered Vercel session sandboxes under the zero-spend policy", () => {
    expect(() => resolveSessionSandboxProvider("vercel", true)).toThrow(/zero-spend policy/);
    expect(() => resolveSessionSandboxProvider("vercel", false)).toThrow(/zero-spend policy/);
  });

  it("blocks metered Sprites session sandboxes under the zero-spend policy", () => {
    expect(() => resolveSessionSandboxProvider("sprites", false)).toThrow(/zero-spend policy/);
    expect(() => resolveSessionSandboxProvider("sprites", true)).toThrow(/zero-spend policy/);
  });

  it("rejects unknown providers rather than falling back", () => {
    expect(() => resolveSessionSandboxProvider("docker", true)).toThrow(/not installed/);
  });
});
