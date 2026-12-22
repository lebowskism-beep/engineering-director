import { createHash } from "node:crypto";
import { analyzeNodeDependencyManifest } from "./dependency-manifest.js";
import { analyzeNpmLockfile } from "./npm-lockfile.js";
import { selectLockedNpmArtifact } from "./npm-artifact-selection.js";
import { validateWorkspaceText } from "./workspace-path.js";

export const MAX_NPM_INSTALL_PLAN_PACKAGES = 100;

export interface NpmInstallPlanPackage {
  packageKey: string;
  name: string;
  version: string;
  hasInstallScript: boolean;
}

export interface NpmInstallPlanReport {
  status: "ready" | "blocked" | "no-dependencies";
  packageManager: string | null;
  nodeEngine: string | null;
  lockfileVersion: 2 | 3 | null;
  directDependencyCount: number;
  packageCount: number;
  installScriptPackageCount: number;
  rootLifecycleScripts: string[];
  registryOrigin: "https://registry.npmjs.org";
  packageJsonSha256: string;
  packageLockSha256: string;
  planId: string | null;
  requiresUserApproval: boolean;
  packages: NpmInstallPlanPackage[];
  warnings: string[];
  reason?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function blocked(
  reason: string,
  packageJsonSha256 = "",
  packageLockSha256 = "",
): NpmInstallPlanReport {
  return {
    status: "blocked",
    packageManager: null,
    nodeEngine: null,
    lockfileVersion: null,
    directDependencyCount: 0,
    packageCount: 0,
    installScriptPackageCount: 0,
    rootLifecycleScripts: [],
    registryOrigin: "https://registry.npmjs.org",
    packageJsonSha256,
    packageLockSha256,
    planId: null,
    requiresUserApproval: false,
    packages: [],
    warnings: [],
    reason,
  };
}

/**
 * Produces a read-only, approval-gated npm install plan from a package manifest
 * and lockfile fetched from the same immutable GitHub commit. It does not
 * download, extract, install, or execute package code.
 */
export function createNpmInstallPlan(
  packageJsonContent: string,
  packageLockContent: string,
): NpmInstallPlanReport {
  let manifestSize: number;
  let lockfileSize: number;
  try {
    manifestSize = validateWorkspaceText(packageJsonContent);
    lockfileSize = validateWorkspaceText(packageLockContent);
  } catch {
    return blocked("The package manifest or lockfile is invalid or exceeds the 100 KB file limit.");
  }

  const packageJsonSha256 = sha256(packageJsonContent);
  const packageLockSha256 = sha256(packageLockContent);
  if (manifestSize === 0 || lockfileSize === 0) {
    return blocked("The package manifest and lockfile must both be non-empty.", packageJsonSha256, packageLockSha256);
  }

  const manifestReport = analyzeNodeDependencyManifest(
    packageJsonContent,
    ["package-lock.json"],
  );
  if (manifestReport.status !== "analyzed") {
    return blocked("The root package.json is invalid.", packageJsonSha256, packageLockSha256);
  }
  if (
    manifestReport.inferredPackageManager !== "npm" ||
    manifestReport.packageManagerLockfileStatus !== "matching-staged" ||
    !manifestReport.packageManager ||
    !/^npm@\d+\.\d+\.\d+(?:\+.*)?$/.test(manifestReport.packageManager)
  ) {
    return blocked(
      "Dependency planning requires a version-pinned npm packageManager field matching the root package-lock.json.",
      packageJsonSha256,
      packageLockSha256,
    );
  }
  if (manifestReport.dependencyCount > 500) {
    return blocked("The package manifest declares more than 500 direct dependencies.", packageJsonSha256, packageLockSha256);
  }

  let manifest: unknown;
  let lockfile: unknown;
  try {
    manifest = JSON.parse(packageJsonContent);
    lockfile = JSON.parse(packageLockContent);
  } catch {
    return blocked("The package manifest or lockfile is not valid JSON.", packageJsonSha256, packageLockSha256);
  }
  if (!isRecord(manifest) || !isRecord(lockfile) || !isRecord(lockfile.packages)) {
    return blocked("The package manifest or npm lockfile has an unsupported structure.", packageJsonSha256, packageLockSha256);
  }

  for (const section of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const value = manifest[section];
    if (value !== undefined && !isRecord(value)) {
      return blocked(`The package.json ${section} field must be an object.`, packageJsonSha256, packageLockSha256);
    }
    if (isRecord(value) && Object.values(value).some((requested) => typeof requested !== "string")) {
      return blocked(`The package.json ${section} entries must all be string version requests.`, packageJsonSha256, packageLockSha256);
    }
  }

  const lockReport = analyzeNpmLockfile(packageLockContent);
  if (lockReport.status !== "analyzed" || (lockReport.lockfileVersion !== 2 && lockReport.lockfileVersion !== 3)) {
    return blocked("Only valid npm lockfile v2/v3 files can be planned.", packageJsonSha256, packageLockSha256);
  }
  if (lockReport.packageCount > MAX_NPM_INSTALL_PLAN_PACKAGES) {
    return blocked(
      `The lockfile contains more than ${MAX_NPM_INSTALL_PLAN_PACKAGES} package entries; the current acquisition plan is capped.`,
      packageJsonSha256,
      packageLockSha256,
    );
  }
  if (
    lockReport.resolvedPackageCount !== lockReport.packageCount ||
    lockReport.missingIntegrityCount > 0 ||
    lockReport.malformedIntegrityCount > 0 ||
    lockReport.weakIntegrityCount > 0 ||
    lockReport.linkedPackageCount > 0 ||
    lockReport.unsafeSourceCount > 0 ||
    lockReport.externalRegistryOriginCount > 0
  ) {
    return blocked(
      "The lockfile contains missing or weak integrity, linked packages, or tarball sources outside the fixed public npm registry.",
      packageJsonSha256,
      packageLockSha256,
    );
  }

  const rootPackage = lockfile.packages[""];
  if (!isRecord(rootPackage)) {
    return blocked("The npm lockfile root package entry is missing or malformed.", packageJsonSha256, packageLockSha256);
  }
  if (
    typeof manifest.name === "string" &&
    typeof rootPackage.name === "string" &&
    manifest.name !== rootPackage.name
  ) {
    return blocked("The package.json name does not match the npm lockfile root entry.", packageJsonSha256, packageLockSha256);
  }
  if (
    typeof manifest.version === "string" &&
    typeof rootPackage.version === "string" &&
    manifest.version !== rootPackage.version
  ) {
    return blocked("The package.json version does not match the npm lockfile root entry.", packageJsonSha256, packageLockSha256);
  }
  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const manifestSection = manifest[section] ?? {};
    const rawLockfileSection = rootPackage[section];
    const lockfileSection = rawLockfileSection === undefined ? {} : rawLockfileSection;
    if (!isRecord(lockfileSection)) {
      return blocked(`The npm lockfile root ${section} entry is malformed.`, packageJsonSha256, packageLockSha256);
    }
    const normalizedManifest = Object.entries(manifestSection as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right));
    const normalizedLockfile = Object.entries(lockfileSection)
      .sort(([left], [right]) => left.localeCompare(right));
    if (JSON.stringify(normalizedManifest) !== JSON.stringify(normalizedLockfile)) {
      return blocked(`The package.json ${section} declarations do not match the npm lockfile root entry.`, packageJsonSha256, packageLockSha256);
    }
  }
  if (rootPackage.peerDependencies !== undefined) {
    if (!isRecord(rootPackage.peerDependencies)) {
      return blocked("The npm lockfile root peerDependencies entry is malformed.", packageJsonSha256, packageLockSha256);
    }
    const manifestPeers = Object.entries((manifest.peerDependencies ?? {}) as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right));
    const lockfilePeers = Object.entries(rootPackage.peerDependencies)
      .sort(([left], [right]) => left.localeCompare(right));
    if (JSON.stringify(manifestPeers) !== JSON.stringify(lockfilePeers)) {
      return blocked("The package.json peerDependencies declarations do not match the npm lockfile root entry.", packageJsonSha256, packageLockSha256);
    }
  }

  const packageEntries = Object.entries(lockfile.packages)
    .filter(([key]) => key !== "")
    .sort(([left], [right]) => left.localeCompare(right));
  if (manifestReport.dependencyCount === 0 && packageEntries.length === 0) {
    return {
      status: "no-dependencies",
      packageManager: manifestReport.packageManager,
      nodeEngine: manifestReport.nodeEngine,
      lockfileVersion: lockReport.lockfileVersion,
      directDependencyCount: 0,
      packageCount: 0,
      installScriptPackageCount: 0,
      rootLifecycleScripts: manifestReport.lifecycleScripts,
      registryOrigin: "https://registry.npmjs.org",
      packageJsonSha256,
      packageLockSha256,
      planId: null,
      requiresUserApproval: false,
      packages: [],
      warnings: [],
    };
  }
  if (manifestReport.dependencyCount === 0 || packageEntries.length === 0) {
    return blocked("The package manifest and lockfile dependency graphs are inconsistent.", packageJsonSha256, packageLockSha256);
  }

  const packages: NpmInstallPlanPackage[] = [];
  try {
    for (const [packageKey] of packageEntries) {
      const selected = selectLockedNpmArtifact(packageLockContent, packageKey);
      packages.push({
        packageKey: selected.packageKey,
        name: selected.name,
        version: selected.version,
        hasInstallScript: selected.hasInstallScript,
      });
    }
  } catch {
    return blocked("One or more lockfile package entries failed strict registry, path, or integrity validation.", packageJsonSha256, packageLockSha256);
  }

  if (packages.length !== lockReport.packageCount) {
    return blocked("The package plan did not account for every lockfile entry.", packageJsonSha256, packageLockSha256);
  }

  const installScriptPackageCount = packages.filter((item) => item.hasInstallScript).length;
  const warnings = [
    "SRI metadata is syntax/algorithm/length checked only; no package bytes have been downloaded or cryptographically verified in this planning step.",
    ...(installScriptPackageCount > 0
      ? ["Some packages declare install scripts. A future installer must skip all lifecycle scripts; packages requiring generated binaries may not work."]
      : []),
    ...(manifestReport.lifecycleScripts.length > 0
      ? ["The root package defines lifecycle scripts. They must not run during dependency acquisition."]
      : []),
    ...(manifestReport.nodeEngine
      ? ["The isolated runtime must satisfy the declared Node.js engine range before installation or tests."]
      : []),
    "Tarball sizes and aggregate download size are not estimated; this plan performs no downloads.",
    "This is a read-only plan. Artifact acquisition and installation require separate explicit user approval.",
  ];
  const planId = sha256(JSON.stringify({
    packageJsonSha256,
    packageLockSha256,
    packageManager: manifestReport.packageManager,
    nodeEngine: manifestReport.nodeEngine,
    lockfileVersion: lockReport.lockfileVersion,
    packages: packages.map(({ packageKey, name, version }) => ({ packageKey, name, version })),
  }));

  return {
    status: "ready",
    packageManager: manifestReport.packageManager,
    nodeEngine: manifestReport.nodeEngine,
    lockfileVersion: lockReport.lockfileVersion,
    directDependencyCount: manifestReport.dependencyCount,
    packageCount: packages.length,
    installScriptPackageCount,
    rootLifecycleScripts: manifestReport.lifecycleScripts,
    registryOrigin: "https://registry.npmjs.org",
    packageJsonSha256,
    packageLockSha256,
    planId,
    requiresUserApproval: true,
    packages,
    warnings,
  };
}
