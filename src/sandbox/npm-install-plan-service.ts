import { createHash } from "node:crypto";
import { readRepositoryFile } from "../github/github-readonly.js";
import { parseRepositoryTarget } from "../security/repository-target.js";
import { createNpmInstallPlan, type NpmInstallPlanReport } from "./npm-install-plan.js";
import { validateWorkspaceText } from "./workspace-path.js";

const PACKAGE_JSON_PATH = "package.json";
const PACKAGE_LOCK_PATH = "package-lock.json";

export interface NpmInstallPlanSource {
  repository: string;
  path: string;
  ref: string | null;
  sizeBytes: number;
  content: string;
}

export interface NpmInstallPlanSources {
  manifest: NpmInstallPlanSource;
  lockfile: NpmInstallPlanSource;
}

export interface NpmInstallPlanDependencies {
  readFile(repository: string, path: string, ref: string): Promise<NpmInstallPlanSource>;
}

export interface NpmCommitInstallPlan extends NpmInstallPlanReport {
  repository: string;
  commitSha: string;
}

function blockedReport(
  repository: string,
  commitSha: string,
  reason: string,
): NpmCommitInstallPlan {
  return {
    status: "blocked",
    repository,
    commitSha,
    packageManager: null,
    nodeEngine: null,
    lockfileVersion: null,
    directDependencyCount: 0,
    packageCount: 0,
    installScriptPackageCount: 0,
    rootLifecycleScripts: [],
    registryOrigin: "https://registry.npmjs.org",
    packageJsonSha256: "",
    packageLockSha256: "",
    planId: null,
    requiresUserApproval: false,
    packages: [],
    warnings: [],
    reason,
  };
}

function verifySource(
  source: NpmInstallPlanSource,
  repository: string,
  path: string,
  commitSha: string,
): void {
  if (
    source.repository !== repository ||
    source.path !== path ||
    source.ref?.toLowerCase() !== commitSha
  ) {
    throw new Error("GitHub did not return the requested file from the immutable commit.");
  }
  if (validateWorkspaceText(source.content) !== source.sizeBytes) {
    throw new Error("GitHub file size metadata did not match the returned content.");
  }
}

/**
 * Builds the source-bound plan from two already-fetched files. Both sources
 * must identify the same repository, root path, and immutable commit.
 */
export function createNpmInstallPlanFromSources(
  input: { repository: string; commitSha: string },
  sources: NpmInstallPlanSources,
): NpmCommitInstallPlan {
  if (!/^[a-f0-9]{40}$/i.test(input.commitSha)) {
    throw new Error("Dependency planning requires a full 40-character commit SHA.");
  }

  const target = parseRepositoryTarget(input.repository);
  const commitSha = input.commitSha.toLowerCase();
  try {
    verifySource(sources.manifest, target.canonical, PACKAGE_JSON_PATH, commitSha);
    verifySource(sources.lockfile, target.canonical, PACKAGE_LOCK_PATH, commitSha);
  } catch {
    return blockedReport(
      target.canonical,
      commitSha,
      "GitHub source provenance or file-size verification failed for the package manifest or lockfile.",
    );
  }

  const report = createNpmInstallPlan(sources.manifest.content, sources.lockfile.content);
  if (report.planId === null) {
    return {
      ...report,
      repository: target.canonical,
      commitSha,
    };
  }

  const planId = createHash("sha256").update(JSON.stringify({
    repository: target.canonical,
    commitSha,
    planDigest: report.planId,
  })).digest("hex");

  return {
    ...report,
    repository: target.canonical,
    commitSha,
    planId,
  };
}

export async function createNpmInstallPlanFromCommit(
  input: { repository: string; commitSha: string },
  dependencies: NpmInstallPlanDependencies,
): Promise<NpmCommitInstallPlan> {
  if (!/^[a-f0-9]{40}$/i.test(input.commitSha)) {
    throw new Error("Dependency planning requires a full 40-character commit SHA.");
  }

  const target = parseRepositoryTarget(input.repository);
  const commitSha = input.commitSha.toLowerCase();
  let manifest: NpmInstallPlanSource;
  let lockfile: NpmInstallPlanSource;
  try {
    [manifest, lockfile] = await Promise.all([
      dependencies.readFile(target.canonical, PACKAGE_JSON_PATH, commitSha),
      dependencies.readFile(target.canonical, PACKAGE_LOCK_PATH, commitSha),
    ]);
  } catch {
    return blockedReport(
      target.canonical,
      commitSha,
      "The root package.json and package-lock.json could not both be read from the requested commit.",
    );
  }

  return createNpmInstallPlanFromSources(
    { repository: target.canonical, commitSha },
    { manifest, lockfile },
  );
}

export const defaultNpmInstallPlanDependencies: NpmInstallPlanDependencies = {
  readFile: readRepositoryFile,
};
