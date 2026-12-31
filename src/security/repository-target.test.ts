import { describe, expect, it } from "vitest";
import { parseRepositoryTarget } from "./repository-target.js";

describe("parseRepositoryTarget", () => {
  it("accepts owner/repository shorthand", () => {
    expect(parseRepositoryTarget("acme/project").canonical).toBe("acme/project");
  });
  it("normalizes a GitHub HTTPS URL", () => {
    expect(parseRepositoryTarget("https://github.com/acme/project.git").canonical)
      .toBe("acme/project");
  });
  it("rejects non-GitHub hosts", () => {
    expect(() => parseRepositoryTarget("https://evil.example/acme/project"))
      .toThrow("Only HTTPS URLs on github.com are accepted.");
  });
  it("rejects nested paths", () => {
    expect(() => parseRepositoryTarget("acme/team/project"))
      .toThrow("Repository target must be owner/repository.");
  });
  it("rejects embedded credentials", () => {
    expect(() => parseRepositoryTarget("https://user:pass@github.com/acme/project")).toThrow();
  });
  it("rejects empty targets", () => {
    expect(() => parseRepositoryTarget("  ")).toThrow("Repository target is required.");
  });
});
