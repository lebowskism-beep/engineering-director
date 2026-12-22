import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createOfflineNpmLockfile,
  type NpmOfflineArtifactReference,
} from "./npm-offline-lockfile.js";

const bytes = Buffer.from("verified fixture tarball");
const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
const artifactSha = createHash("sha256").update(bytes).digest("hex");

function lockfile(lockfileVersion = 3): string {
  return JSON.stringify({
    name: "fixture",
    version: "1.0.0",
    lockfileVersion,
    packages: {
      "": {
        name: "fixture",
        version: "1.0.0",
        dependencies: { example: "^1.0.0" },
      },
      "node_modules/example": {
        name: "example",
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/example/-/example-1.0.0.tgz",
        integrity,
        hasInstallScript: true,
      },
    },
  });
}

const references: NpmOfflineArtifactReference[] = [
  { packageKey: "node_modules/example", sha256: artifactSha },
];

describe("createOfflineNpmLockfile", () => {
  it("rewrites every v3 tarball source to a deterministic internal file path", () => {
    const source = lockfile();
    const result = createOfflineNpmLockfile(source, references);
    const parsed = JSON.parse(result.content);

    expect(result).toMatchObject({
      lockfileVersion: 3,
      packageCount: 1,
      sourceLockfileSha256: createHash("sha256").update(source).digest("hex"),
      artifacts: [{
        packageKey: "node_modules/example",
        sha256: artifactSha,
        relativePath: `.engineering-director/artifacts/${artifactSha}.tgz`,
      }],
    });
    expect(parsed.packages["node_modules/example"]).toMatchObject({
      resolved: `file:.engineering-director/artifacts/${artifactSha}.tgz`,
      integrity,
      hasInstallScript: true,
      name: "example",
      version: "1.0.0",
    });
    expect(result.content).not.toContain("https://registry.npmjs.org");
    expect(result.offlineLockfileSha256).toBe(
      createHash("sha256").update(result.content).digest("hex"),
    );
  });

  it("does not mutate the caller's source lockfile", () => {
    const source = lockfile();
    const before = JSON.parse(source);
    createOfflineNpmLockfile(source, references);
    expect(JSON.parse(source)).toEqual(before);
  });

  it("requires complete, unique artifact references", () => {
    expect(() => createOfflineNpmLockfile(lockfile(), []))
      .toThrow("exactly one verified local artifact reference");
    expect(() => createOfflineNpmLockfile(lockfile(), [
      ...references,
      ...references,
    ])).toThrow("malformed or duplicated");
    expect(() => createOfflineNpmLockfile(lockfile(), [
      { packageKey: "node_modules/other", sha256: artifactSha },
    ])).toThrow("do not cover every lockfile package");
  });

  it("rejects invalid digests and unknown package keys", () => {
    expect(() => createOfflineNpmLockfile(lockfile(), [
      { packageKey: "node_modules/example", sha256: "../escape" },
    ])).toThrow("malformed or duplicated");
    expect(() => createOfflineNpmLockfile(lockfile(), [
      { packageKey: "node_modules/example", sha256: artifactSha },
      { packageKey: "node_modules/extra", sha256: "b".repeat(64) },
    ])).toThrow("exactly one verified local artifact reference");
  });

  it("rejects npm v2, malformed lockfiles, and unsafe package metadata", () => {
    expect(() => createOfflineNpmLockfile(lockfile(2), references))
      .toThrow("v3 only");
    expect(() => createOfflineNpmLockfile("{", references))
      .toThrow("not valid JSON");
    const unsafe = JSON.parse(lockfile());
    unsafe.packages["node_modules/example"].resolved = "https://attacker.example/pkg.tgz";
    expect(() => createOfflineNpmLockfile(JSON.stringify(unsafe), references))
      .toThrow("Only HTTPS tarballs on the default registry");
  });

  it("rejects package graphs over the installation cap", () => {
    const parsed = JSON.parse(lockfile());
    for (let index = 0; index < 101; index += 1) {
      const name = `package-${index}`;
      parsed.packages[`node_modules/${name}`] = {
        name,
        version: "1.0.0",
        resolved: `https://registry.npmjs.org/${name}/-/${name}-1.0.0.tgz`,
        integrity,
      };
    }
    expect(() => createOfflineNpmLockfile(JSON.stringify(parsed), references))
      .toThrow("capped at 100 packages");
  });
});
