import { describe, expect, it } from "vitest";
import { selectLockedNpmArtifact } from "./npm-artifact-selection.js";

const strongIntegrity = "sha512-" + Buffer.alloc(64).toString("base64");
const resolved = "https://registry.npmjs.org/example/-/example-1.0.0.tgz";

function lockfile(
  entry: Record<string, unknown> = {
    name: "example",
    version: "1.0.0",
    resolved,
    integrity: strongIntegrity,
  },
  version = 3,
): string {
  return JSON.stringify({
    name: "sample",
    lockfileVersion: version,
    packages: {
      "": {},
      "node_modules/example": entry,
    },
  });
}

describe("selectLockedNpmArtifact", () => {
  it("selects exact package metadata from npm lockfile v3", () => {
    expect(selectLockedNpmArtifact(lockfile({
      name: "example",
      version: "1.0.0",
      resolved,
      integrity: strongIntegrity,
      hasInstallScript: true,
    }), "node_modules/example")).toEqual({
      lockfileVersion: 3,
      packageKey: "node_modules/example",
      name: "example",
      version: "1.0.0",
      resolvedUrl: resolved,
      integrity: strongIntegrity,
      hasInstallScript: true,
    });
  });

  it("supports npm lockfile v2", () => {
    expect(selectLockedNpmArtifact(lockfile(undefined, 2), "node_modules/example").lockfileVersion)
      .toBe(2);
  });

  it("accepts scoped and nested package keys", () => {
    const packages = {
      "": {},
      "node_modules/@scope/pkg": {
        name: "@scope/pkg",
        version: "2.0.0",
        resolved: "https://registry.npmjs.org/@scope/pkg/-/pkg-2.0.0.tgz",
        integrity: strongIntegrity,
      },
      "node_modules/a/node_modules/b": {
        name: "b",
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/b/-/b-1.0.0.tgz",
        integrity: strongIntegrity,
      },
    };
    const content = JSON.stringify({ lockfileVersion: 3, packages });
    expect(selectLockedNpmArtifact(content, "node_modules/@scope/pkg").name).toBe("@scope/pkg");
    expect(selectLockedNpmArtifact(content, "node_modules/a/node_modules/b").name).toBe("b");
  });

  it("rejects invalid package keys and traversal", () => {
    for (const key of [
      "",
      "example",
      "/node_modules/example",
      "node_modules/../example",
      "node_modules//example",
      "node_modules/example/child",
      "node_modules/example\\child",
      "node_modules/foo bar",
      "node_modules/",
    ]) {
      expect(() => selectLockedNpmArtifact(lockfile(), key)).toThrow("package key is invalid");
    }
  });

  it("rejects package keys that are not present in the lockfile", () => {
    expect(() => selectLockedNpmArtifact(lockfile(), "node_modules/other"))
      .toThrow("not present");
  });

  it("rejects linked and malformed package entries", () => {
    expect(() => selectLockedNpmArtifact(lockfile({ link: true }), "node_modules/example"))
      .toThrow("Local and linked");
    expect(() => selectLockedNpmArtifact(lockfile("bad" as unknown as Record<string, unknown>), "node_modules/example"))
      .toThrow("entry is invalid");
  });

  it("rejects external and non-default-port tarball URLs", () => {
    for (const url of [
      "https://packages.example.test/example.tgz",
      "https://registry.npmjs.org:444/example.tgz",
      "http://registry.npmjs.org/example.tgz",
    ]) {
      expect(() => selectLockedNpmArtifact(lockfile({
        name: "example",
        version: "1.0.0",
        resolved: url,
        integrity: strongIntegrity,
      }), "node_modules/example")).toThrow("registry.npmjs.org");
    }
    expect(() => selectLockedNpmArtifact(lockfile({
      name: "example",
      version: "1.0.0",
      resolved: "not a url",
      integrity: strongIntegrity,
    }), "node_modules/example")).toThrow("URL is invalid");
  });

  it("rejects missing, malformed, and SHA-1-only integrity metadata", () => {
    expect(() => selectLockedNpmArtifact(lockfile({
      name: "example", version: "1.0.0", resolved,
    }), "node_modules/example")).toThrow("missing required bounded metadata");
    expect(() => selectLockedNpmArtifact(lockfile({
      name: "example", version: "1.0.0", resolved, integrity: "sha512-YWJj",
    }), "node_modules/example")).toThrow("integrity metadata is malformed");
    expect(() => selectLockedNpmArtifact(lockfile({
      name: "example",
      version: "1.0.0",
      resolved,
      integrity: "sha1-" + Buffer.alloc(20).toString("base64"),
    }), "node_modules/example")).toThrow("SHA-1-only");
  });

  it("rejects malformed install-script flags and control characters", () => {
    expect(() => selectLockedNpmArtifact(lockfile({
      name: "example", version: "1.0.0", resolved, integrity: strongIntegrity,
      hasInstallScript: "true",
    }), "node_modules/example")).toThrow("install-script flag is malformed");
    expect(() => selectLockedNpmArtifact(lockfile({
      name: "bad name", version: "1.0.0", resolved, integrity: strongIntegrity,
    }), "node_modules/example")).toThrow("whitespace or control characters");
    expect(() => selectLockedNpmArtifact(lockfile({
      name: "bad\nname", version: "1.0.0", resolved, integrity: strongIntegrity,
    }), "node_modules/example")).toThrow("whitespace or control characters");
  });

  it("rejects unsupported lockfiles, invalid JSON, and oversized content", () => {
    expect(() => selectLockedNpmArtifact(JSON.stringify({ lockfileVersion: 1, packages: {} }), "node_modules/example"))
      .toThrow("versions 2 and 3");
    expect(() => selectLockedNpmArtifact("{", "node_modules/example")).toThrow("valid JSON");
    expect(() => selectLockedNpmArtifact(" ".repeat(100_001), "node_modules/example")).toThrow();
  });
});
