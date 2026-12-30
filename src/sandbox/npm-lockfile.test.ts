import { describe, expect, it } from "vitest";
import { analyzeNpmLockfile } from "./npm-lockfile.js";

function lockfile(packages: Record<string, unknown>, version = 3): string {
  return JSON.stringify({ name: "sample", lockfileVersion: version, packages: { "": {}, ...packages } });
}

const strongIntegrity = "sha512-" + Buffer.alloc(64).toString("base64");

describe("analyzeNpmLockfile", () => {
  it("analyzes npm registry packages with strong integrity metadata", () => {
    const result = analyzeNpmLockfile(lockfile({
      "node_modules/left-pad": {
        name: "left-pad",
        version: "1.3.0",
        resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz",
        integrity: strongIntegrity,
      },
    }));

    expect(result).toMatchObject({
      status: "analyzed",
      lockfileVersion: 3,
      packageCount: 1,
      resolvedPackageCount: 1,
      missingIntegrityCount: 0,
      malformedIntegrityCount: 0,
      weakIntegrityCount: 0,
      unsafeSourceCount: 0,
      packages: [{
        name: "left-pad",
        version: "1.3.0",
        source: "npm-registry",
        integrity: "strong",
      }],
    });
  });

  it("flags external HTTPS origins without trusting them", () => {
    const result = analyzeNpmLockfile(lockfile({
      "node_modules/private-pkg": {
        name: "private-pkg",
        version: "2.0.0",
        resolved: "https://packages.example.test/private-pkg.tgz",
        integrity: strongIntegrity,
      },
    }));
    expect(result.externalRegistryOriginCount).toBe(1);
    expect(result.externalRegistryOrigins).toEqual(["https://packages.example.test"]);
    expect(result.packages[0].source).toBe("external-https");
    expect(result.warnings.join(" ")).toContain("explicit review is required");
  });

  it("flags the npm registry hostname on a non-default port as external", () => {
    const result = analyzeNpmLockfile(lockfile({
      "node_modules/custom-port": {
        resolved: "https://registry.npmjs.org:4443/custom-port.tgz",
        integrity: strongIntegrity,
      },
    }));
    expect(result.packages[0].source).toBe("external-https");
    expect(result.externalRegistryOrigins).toEqual(["https://registry.npmjs.org:4443"]);
  });

  it("flags non-HTTPS, credentialed, and malformed source URLs", () => {
    const result = analyzeNpmLockfile(lockfile({
      "node_modules/http-pkg": {
        resolved: "http://registry.npmjs.org/pkg.tgz",
        integrity: strongIntegrity,
      },
      "node_modules/credential-pkg": {
        resolved: "https://user:pass@registry.npmjs.org/pkg.tgz",
        integrity: strongIntegrity,
      },
      "node_modules/bad-pkg": {
        resolved: "not a url",
        integrity: strongIntegrity,
      },
    }));
    expect(result.unsafeSourceCount).toBe(3);
    expect(result.packages.map((item) => item.source)).toEqual([
      "non-https",
      "invalid-url",
      "invalid-url",
    ]);
  });

  it("counts missing, malformed, and weak integrity metadata", () => {
    const result = analyzeNpmLockfile(lockfile({
      "node_modules/missing": {
        resolved: "https://registry.npmjs.org/missing/-/missing.tgz",
      },
      "node_modules/malformed": {
        resolved: "https://registry.npmjs.org/malformed/-/malformed.tgz",
        integrity: "md5-not-supported",
      },
      "node_modules/weak": {
        resolved: "https://registry.npmjs.org/weak/-/weak.tgz",
        integrity: "sha1-" + Buffer.alloc(20).toString("base64"),
      },
    }));
    expect(result.missingIntegrityCount).toBe(1);
    expect(result.malformedIntegrityCount).toBe(1);
    expect(result.weakIntegrityCount).toBe(1);
  });

  it("parses multiple whitespace-separated integrity digests", () => {
    const result = analyzeNpmLockfile(lockfile({
      "node_modules/multi-hash": {
        resolved: "https://registry.npmjs.org/multi-hash/-/multi-hash.tgz",
        integrity: "sha512-" + Buffer.alloc(64).toString("base64") + "  sha256-" + Buffer.alloc(32).toString("base64"),
      },
    }));
    expect(result.malformedIntegrityCount).toBe(0);
    expect(result.packages[0].integrity).toBe("strong");
  });

  it("does not classify SHA-1 as effective when a stronger digest is present", () => {
    const result = analyzeNpmLockfile(lockfile({
      "node_modules/strongest-wins": {
        resolved: "https://registry.npmjs.org/strongest-wins/-/strongest-wins.tgz",
        integrity: "sha512-" + Buffer.alloc(64).toString("base64") + " sha1-" + Buffer.alloc(20).toString("base64"),
      },
    }));
    expect(result.weakIntegrityCount).toBe(0);
    expect(result.packages[0].integrity).toBe("strong");
  });

  it("rejects integrity strings with the wrong digest byte length", () => {
    const result = analyzeNpmLockfile(lockfile({
      "node_modules/wrong-length": {
        resolved: "https://registry.npmjs.org/wrong-length/-/wrong-length.tgz",
        integrity: "sha512-YWJj",
      },
    }));
    expect(result.malformedIntegrityCount).toBe(1);
  });

  it("detects linked packages and install lifecycle script metadata", () => {
    const result = analyzeNpmLockfile(lockfile({
      "node_modules/local": { link: true },
      "node_modules/native": {
        name: "native",
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/native/-/native.tgz",
        integrity: strongIntegrity,
        hasInstallScript: true,
      },
    }));
    expect(result.linkedPackageCount).toBe(1);
    expect(result.installScriptPackageCount).toBe(1);
    expect(result.missingIntegrityCount).toBe(0);
  });

  it("supports lockfile v2 and rejects unsupported legacy formats", () => {
    expect(analyzeNpmLockfile(lockfile({}, 2)).status).toBe("analyzed");
    expect(analyzeNpmLockfile(JSON.stringify({ lockfileVersion: 1, dependencies: {} })))
      .toMatchObject({ status: "unsupported", packageCount: 0 });
  });

  it("rejects malformed and non-object JSON", () => {
    expect(analyzeNpmLockfile("{").status).toBe("invalid");
    expect(analyzeNpmLockfile("[]").status).toBe("invalid");
  });

  it("caps reported package detail and rejects oversized lockfiles", () => {
    const packages = Object.fromEntries(Array.from({ length: 120 }, (_, index) => [
      `node_modules/pkg-${index}`,
      { name: `pkg-${index}`, version: "1.0.0", integrity: strongIntegrity },
    ]));
    const result = analyzeNpmLockfile(lockfile(packages));
    expect(result.packageCount).toBe(120);
    expect(result.packages).toHaveLength(100);
    expect(result.packagesTruncated).toBe(true);
    expect(() => analyzeNpmLockfile(" ".repeat(100_001))).toThrow();
  });
});
