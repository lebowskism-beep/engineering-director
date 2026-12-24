import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createNpmInstallPlanFromCommit,
  createNpmInstallPlanFromSources,
  type NpmInstallPlanSource,
} from "./npm-install-plan-service.js";

const repository = "example-owner/example-repo";
const commitSha = "a".repeat(40);
const packageBytes = Buffer.from("known package bytes");
const integrity = "sha512-" + createHash("sha512").update(packageBytes).digest("base64");

const packageJson = JSON.stringify({
  name: "fixture",
  version: "1.0.0",
  packageManager: "npm@10.8.2",
  dependencies: { example: "^1.0.0" },
});
const packageLock = JSON.stringify({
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
    },
  },
});

function source(path: string, content: string, overrides: Partial<NpmInstallPlanSource> = {}): NpmInstallPlanSource {
  return {
    repository,
    path,
    ref: commitSha,
    sizeBytes: Buffer.byteLength(content, "utf8"),
    content,
    ...overrides,
  };
}

describe("createNpmInstallPlanFromSources", () => {
  it("creates the same source-bound plan from already verified root files", async () => {
    const sources = {
      manifest: source("package.json", packageJson),
      lockfile: source("package-lock.json", packageLock),
    };
    const fromSources = createNpmInstallPlanFromSources(
      { repository, commitSha },
      sources,
    );
    const fromCommit = await createNpmInstallPlanFromCommit(
      { repository, commitSha },
      {
        readFile: async (_repository, path) =>
          path === "package.json" ? sources.manifest : sources.lockfile,
      },
    );
    expect(fromSources.planId).toBe(fromCommit.planId);
    expect(fromSources.status).toBe("ready");
  });

  it("blocks a source snapshot whose repository, path, ref, or size differs", () => {
    const cases: Array<Partial<NpmInstallPlanSource>> = [
      { repository: "other/repository" },
      { path: "other.json" },
      { ref: "b".repeat(40) },
      { sizeBytes: 0 },
    ];
    for (const overrides of cases) {
      const result = createNpmInstallPlanFromSources(
        { repository, commitSha },
        {
          manifest: source("package.json", packageJson, overrides),
          lockfile: source("package-lock.json", packageLock),
        },
      );
      expect(result.status).toBe("blocked");
      expect(result.reason).toContain("provenance or file-size verification");
    }
  });
});

describe("createNpmInstallPlanFromCommit", () => {
  it("reads package.json and package-lock.json from the same immutable commit", async () => {
    const readFile = vi.fn(async (_repository: string, path: string) =>
      path === "package.json" ? source(path, packageJson) : source(path, packageLock),
    );
    const result = await createNpmInstallPlanFromCommit(
      { repository, commitSha },
      { readFile },
    );

    expect(readFile).toHaveBeenCalledTimes(2);
    expect(readFile).toHaveBeenCalledWith(repository, "package.json", commitSha);
    expect(readFile).toHaveBeenCalledWith(repository, "package-lock.json", commitSha);
    expect(result).toMatchObject({
      status: "ready",
      repository,
      commitSha,
      requiresUserApproval: true,
      packageCount: 1,
      packages: [{ name: "example", version: "1.0.0" }],
    });
    expect(result.planId).toMatch(/^[a-f0-9]{64}$/);
  });

  it("binds the plan identifier to the repository and commit", async () => {
    const readFile = async (_repository: string, path: string) =>
      path === "package.json" ? source(path, packageJson) : source(path, packageLock);
    const first = await createNpmInstallPlanFromCommit(
      { repository, commitSha },
      { readFile },
    );
    const otherCommit = await createNpmInstallPlanFromCommit(
      { repository, commitSha: "b".repeat(40) },
      { readFile: async (_repository, path) =>
        path === "package.json"
          ? source(path, packageJson, { ref: "b".repeat(40) })
          : source(path, packageLock, { ref: "b".repeat(40) }) },
    );
    expect(first.planId).not.toBe(otherCommit.planId);
  });

  it("requires a full commit SHA before reading files", async () => {
    const readFile = vi.fn();
    await expect(createNpmInstallPlanFromCommit(
      { repository, commitSha: "main" },
      { readFile },
    )).rejects.toThrow("full 40-character commit SHA");
    expect(readFile).not.toHaveBeenCalled();
  });

  it("fails closed when either root file cannot be read", async () => {
    const result = await createNpmInstallPlanFromCommit(
      { repository, commitSha },
      {
        readFile: async (_repository, path) => {
          if (path === "package-lock.json") throw new Error("404");
          return source(path, packageJson);
        },
      },
    );
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("could not both be read");
  });

  it("rejects mismatched repository, path, ref, and size metadata", async () => {
    const cases: Array<Partial<NpmInstallPlanSource>> = [
      { repository: "other/repository" },
      { path: "other.json" },
      { ref: "b".repeat(40) },
      { sizeBytes: 1 },
    ];
    for (const overrides of cases) {
      const result = await createNpmInstallPlanFromCommit(
        { repository, commitSha },
        {
          readFile: async (_repository, path) => source(
            path,
            path === "package.json" ? packageJson : packageLock,
            overrides,
          ),
        },
      );
      expect(result.status).toBe("blocked");
      expect(result.reason).toContain("provenance or file-size verification");
    }
  });

  it("returns a no-dependencies report without an approval requirement", async () => {
    const emptyManifest = JSON.stringify({
      name: "fixture",
      version: "1.0.0",
      packageManager: "npm@10.8.2",
      dependencies: {},
    });
    const emptyLock = JSON.stringify({
      name: "fixture",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: { "": { name: "fixture", version: "1.0.0" } },
    });
    const result = await createNpmInstallPlanFromCommit(
      { repository, commitSha },
      {
        readFile: async (_repository, path) =>
          path === "package.json" ? source(path, emptyManifest) : source(path, emptyLock),
      },
    );
    expect(result).toMatchObject({
      status: "no-dependencies",
      requiresUserApproval: false,
      planId: null,
    });
  });
});
