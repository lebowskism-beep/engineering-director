import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createNpmInstallPlan,
} from "./npm-install-plan.js";

const repository = "example-owner/example-repo";
const commitSha = "a".repeat(40);
const packageBytes = Buffer.from("known package bytes");
const integrity = "sha512-" + createHash("sha512").update(packageBytes).digest("base64");

function manifest(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name: "fixture",
    version: "1.0.0",
    packageManager: "npm@10.8.2",
    dependencies: { example: "^1.0.0" },
    ...overrides,
  });
}

function lockfile(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name: "fixture",
    version: "1.0.0",
    lockfileVersion: 3,
    packages: {
      "": { name: "fixture", version: "1.0.0", dependencies: { example: "^1.0.0" } },
      "node_modules/example": {
        name: "example",
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/example/-/example-1.0.0.tgz",
        integrity,
        hasInstallScript: false,
      },
    },
    ...overrides,
  });
}

describe("createNpmInstallPlan", () => {
  it("creates a deterministic approval-gated plan from pinned npm v3 metadata", () => {
    const packageJson = manifest();
    const packageLock = lockfile();
    const report = createNpmInstallPlan(packageJson, packageLock);
    const repeated = createNpmInstallPlan(packageJson, packageLock);

    expect(report).toMatchObject({
      status: "ready",
      packageManager: "npm@10.8.2",
      lockfileVersion: 3,
      directDependencyCount: 1,
      packageCount: 1,
      installScriptPackageCount: 0,
      registryOrigin: "https://registry.npmjs.org",
      requiresUserApproval: true,
      packages: [{
        packageKey: "node_modules/example",
        name: "example",
        version: "1.0.0",
        hasInstallScript: false,
      }],
    });
    expect(report.planId).toMatch(/^[a-f0-9]{64}$/);
    expect(report.planId).toBe(repeated.planId);
    expect(report).not.toHaveProperty("resolvedUrl");
    expect(report).not.toHaveProperty("integrity");
  });

  it("warns about package and root lifecycle scripts without authorizing their execution", () => {
    const report = createNpmInstallPlan(
      manifest({ scripts: { postinstall: "node setup.js" } }),
      lockfile({
        packages: {
          "": { name: "fixture", version: "1.0.0", dependencies: { example: "^1.0.0" } },
          "node_modules/example": {
            name: "example",
            version: "1.0.0",
            resolved: "https://registry.npmjs.org/example/-/example-1.0.0.tgz",
            integrity,
            hasInstallScript: true,
          },
        },
      }),
    );
    expect(report.status).toBe("ready");
    expect(report.installScriptPackageCount).toBe(1);
    expect(report.rootLifecycleScripts).toEqual(["postinstall"]);
    expect(report.warnings.join(" ")).toContain("must skip all lifecycle scripts");
    expect(report.warnings.join(" ")).toContain("must not run during dependency acquisition");
  });

  it("returns no-dependencies for an empty, matching npm lockfile", () => {
    const report = createNpmInstallPlan(
      manifest({ dependencies: {} }),
      lockfile({ packages: { "": { name: "fixture", version: "1.0.0" } } }),
    );
    expect(report).toMatchObject({
      status: "no-dependencies",
      packageCount: 0,
      directDependencyCount: 0,
      requiresUserApproval: false,
      planId: null,
    });
  });

  it("requires an exact npm patch version and matching root lockfile", () => {
    for (const packageManager of ["npm@10", "npm@10.8", "pnpm@9.0.0", undefined]) {
      const report = createNpmInstallPlan(
        manifest({ packageManager }),
        lockfile(),
      );
      expect(report.status).toBe("blocked");
      expect(report.reason).toContain("version-pinned npm");
    }
    const mismatch = createNpmInstallPlan(
      manifest({ name: "different-name" }),
      lockfile(),
    );
    expect(mismatch.status).toBe("blocked");
    expect(mismatch.reason).toContain("name does not match");
  });

  it("blocks unsupported, oversized, or inconsistent dependency graphs", () => {
    const v1 = createNpmInstallPlan(
      manifest(),
      lockfile({ lockfileVersion: 1 }),
    );
    expect(v1.status).toBe("blocked");

    const manyPackages: Record<string, unknown> = {
      "": { name: "fixture", version: "1.0.0", dependencies: { example: "^1.0.0" } },
    };
    for (let index = 0; index < 101; index += 1) {
      manyPackages[`node_modules/package-${index}`] = {
        name: `package-${index}`,
        version: "1.0.0",
        resolved: `https://registry.npmjs.org/package-${index}/-/package-${index}-1.0.0.tgz`,
        integrity,
      };
    }
    const tooMany = createNpmInstallPlan(
      manifest(),
      lockfile({ packages: manyPackages }),
    );
    expect(tooMany.status).toBe("blocked");
    expect(tooMany.reason).toContain("more than 100");

    const mismatch = createNpmInstallPlan(
      manifest({ dependencies: {} }),
      lockfile(),
    );
    expect(mismatch.status).toBe("blocked");
    expect(mismatch.reason).toContain("dependencies declarations do not match");
  });

  it("blocks custom registry origins, weak integrity, linked packages, and missing integrity", () => {
    const external = createNpmInstallPlan(
      manifest(),
      lockfile({
        packages: {
          "": { name: "fixture", version: "1.0.0", dependencies: { example: "^1.0.0" } },
          "node_modules/example": {
            name: "example",
            version: "1.0.0",
            resolved: "https://packages.example.test/example.tgz",
            integrity,
          },
        },
      }),
    );
    expect(external.status).toBe("blocked");
    expect(external.reason).toContain("fixed public npm registry");

    const weakIntegrity = "sha1-" + createHash("sha1").update(packageBytes).digest("base64");
    const weak = createNpmInstallPlan(
      manifest(),
      lockfile({
        packages: {
          "": { name: "fixture", version: "1.0.0", dependencies: { example: "^1.0.0" } },
          "node_modules/example": {
            name: "example",
            version: "1.0.0",
            resolved: "https://registry.npmjs.org/example/-/example-1.0.0.tgz",
            integrity: weakIntegrity,
          },
        },
      }),
    );
    expect(weak.status).toBe("blocked");

    const linked = createNpmInstallPlan(
      manifest(),
      lockfile({
        packages: {
          "": { name: "fixture", version: "1.0.0", dependencies: { example: "^1.0.0" } },
          "node_modules/example": { link: true },
        },
      }),
    );
    expect(linked.status).toBe("blocked");

    const missingIntegrity = createNpmInstallPlan(
      manifest(),
      lockfile({
        packages: {
          "": { name: "fixture", version: "1.0.0", dependencies: { example: "^1.0.0" } },
          "node_modules/example": {
            name: "example",
            version: "1.0.0",
            resolved: "https://registry.npmjs.org/example/-/example-1.0.0.tgz",
          },
        },
      }),
    );
    expect(missingIntegrity.status).toBe("blocked");
  });

  it("blocks peer dependencies omitted from the npm lockfile root metadata", () => {
    const report = createNpmInstallPlan(
      manifest({ peerDependencies: { react: "^18.0.0" } }),
      lockfile(),
    );
    expect(report.status).toBe("blocked");
    expect(report.reason).toContain("peerDependencies declarations do not match");
  });

  it("blocks malformed dependency declarations and invalid JSON", () => {
    const malformedDependencies = createNpmInstallPlan(
      manifest({ dependencies: "not-an-object" }),
      lockfile(),
    );
    expect(malformedDependencies.status).toBe("blocked");
    expect(malformedDependencies.reason).toContain("dependencies field");

    const invalid = createNpmInstallPlan("{", lockfile());
    expect(invalid.status).toBe("blocked");
  });
});
