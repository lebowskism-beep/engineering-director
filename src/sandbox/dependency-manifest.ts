import { validateWorkspaceText } from "./workspace-path.js";

export const MAX_PACKAGE_DEPENDENCIES = 500;
export const MAX_REPORTED_DEPENDENCIES = 100;
export const MAX_REPORTED_SCRIPTS = 100;
const MAX_WARNINGS = 20;
const MAX_TEXT_FIELD_LENGTH = 200;

function cleanText(value: string): string {
  return value.split("").map((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? " " : character;
  }).join("").slice(0, MAX_TEXT_FIELD_LENGTH);
}

const LOCKFILES = {
  npm: ["package-lock.json", "npm-shrinkwrap.json"],
  pnpm: ["pnpm-lock.yaml"],
  yarn: ["yarn.lock"],
  bun: ["bun.lock"],
} as const;

type PackageManager = keyof typeof LOCKFILES;

export interface DependencyManifestReport {
  status: "analyzed" | "invalid";
  packageName: string | null;
  packageManager: string | null;
  inferredPackageManager: PackageManager | null;
  packageManagerLockfileStatus: "matching-staged" | "mismatch" | "no-staged-lockfile" | "staged-without-declaration" | "ambiguous";
  stagedLockfiles: string[];
  nodeEngine: string | null;
  scripts: string[];
  lifecycleScripts: string[];
  dependencyCount: number;
  dependencies: Array<{ section: string; name: string; requested: string }>;
  dependenciesTruncated: boolean;
  scriptsTruncated: boolean;
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePackageManager(value: unknown): PackageManager | null {
  if (typeof value !== "string") return null;
  const match = /^(npm|pnpm|yarn|bun)@([0-9]+(?:\.[0-9]+){0,2})(?:\+.*)?$/.exec(value);
  return match ? match[1] as PackageManager : null;
}

function normalizeLockfiles(lockfiles: readonly string[]): string[] {
  const known = new Set<string>(Object.values(LOCKFILES).flat());
  return [...new Set(lockfiles.filter((name) => known.has(name)))].sort();
}

export function analyzeNodeDependencyManifest(
  content: string,
  stagedLockfiles: readonly string[] = [],
): DependencyManifestReport {
  validateWorkspaceText(content);
  const warnings: string[] = [];
  const addWarning = (message: string) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(cleanText(message));
  };
  let manifest: unknown;

  try {
    manifest = JSON.parse(content);
  } catch {
    return {
      status: "invalid",
      packageName: null,
      packageManager: null,
      inferredPackageManager: null,
      packageManagerLockfileStatus: "no-staged-lockfile",
      stagedLockfiles: [],
      nodeEngine: null,
      scripts: [],
      lifecycleScripts: [],
      dependencyCount: 0,
      dependencies: [],
      dependenciesTruncated: false,
      scriptsTruncated: false,
      warnings: ["package.json is not valid JSON."],
    };
  }

  if (!isRecord(manifest)) {
    return {
      status: "invalid",
      packageName: null,
      packageManager: null,
      inferredPackageManager: null,
      packageManagerLockfileStatus: "no-staged-lockfile",
      stagedLockfiles: [],
      nodeEngine: null,
      scripts: [],
      lifecycleScripts: [],
      dependencyCount: 0,
      dependencies: [],
      dependenciesTruncated: false,
      scriptsTruncated: false,
      warnings: ["package.json must contain a JSON object."],
    };
  }

  const lockfiles = normalizeLockfiles(stagedLockfiles);
  const declaredManager = typeof manifest.packageManager === "string"
    ? cleanText(manifest.packageManager)
    : null;
  const parsedManager = parsePackageManager(manifest.packageManager);
  if (declaredManager && !parsedManager) {
    addWarning("The packageManager field is not a supported, version-pinned npm, pnpm, yarn, or bun declaration.");
  }

  const candidates = (Object.entries(LOCKFILES) as Array<[PackageManager, readonly string[]]>)
    .filter(([, names]) => names.some((name) => lockfiles.includes(name)))
    .map(([manager]) => manager);
  const inferredPackageManager = candidates.length === 1 ? candidates[0] : null;
  const packageManagerLockfileStatus = candidates.length > 1
    ? "ambiguous" as const
    : lockfiles.length === 0
      ? "no-staged-lockfile" as const
      : parsedManager && inferredPackageManager === parsedManager
        ? "matching-staged" as const
        : parsedManager
          ? "mismatch" as const
          : "staged-without-declaration" as const;

  if (packageManagerLockfileStatus === "ambiguous") {
    addWarning("Multiple package-manager lockfiles are staged. Resolve the package-manager choice before dependency provisioning.");
  } else if (packageManagerLockfileStatus === "mismatch") {
    addWarning("The declared package manager does not match the staged lockfile.");
  } else if (packageManagerLockfileStatus === "no-staged-lockfile") {
    addWarning("No supported lockfile is staged. This does not prove the repository has no lockfile; stage the root lockfile before provisioning.");
  } else if (packageManagerLockfileStatus === "staged-without-declaration") {
    addWarning("A lockfile is staged, but package.json does not declare a version-pinned packageManager field.");
  }

  const dependencySections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;
  const dependencies: DependencyManifestReport["dependencies"] = [];
  let dependencyCount = 0;

  for (const section of dependencySections) {
    const value = manifest[section];
    if (value === undefined) continue;
    if (!isRecord(value)) {
      addWarning(`The ${section} field is not an object and was ignored.`);
      continue;
    }
    for (const [name, requested] of Object.entries(value)) {
      dependencyCount += 1;
      if (typeof requested !== "string") {
        addWarning("One or more dependency entries had non-string version requests and were omitted.");
        continue;
      }
      if (dependencies.length < MAX_REPORTED_DEPENDENCIES) {
        dependencies.push({
          section,
          name: name.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200),
          requested: requested.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200),
        });
      }
    }
  }

  if (dependencyCount > MAX_PACKAGE_DEPENDENCIES) {
    addWarning(`The manifest declares more than ${MAX_PACKAGE_DEPENDENCIES} dependencies; provisioning review is required.`);
  }
  const scriptsRecord = isRecord(manifest.scripts) ? manifest.scripts : {};
  const scriptNames = Object.keys(scriptsRecord).map(cleanText).sort();
  const lifecycleNames = ["preinstall", "install", "postinstall", "prepare"];
  const lifecycleScripts = lifecycleNames.filter((name) => typeof scriptsRecord[name] === "string");
  if (lifecycleScripts.length > 0) {
    addWarning("Install lifecycle scripts are present. They must not run during dependency acquisition.");
  }
  if (scriptNames.length > MAX_REPORTED_SCRIPTS) {
    addWarning(`Only the first ${MAX_REPORTED_SCRIPTS} script names are reported.`);
  }
  if (dependencyCount > MAX_REPORTED_DEPENDENCIES) {
    addWarning(`Only the first ${MAX_REPORTED_DEPENDENCIES} dependency entries are reported.`);
  }

  const engines = isRecord(manifest.engines) ? manifest.engines : {};
  return {
    status: "analyzed",
    packageName: typeof manifest.name === "string" ? cleanText(manifest.name) : null,
    packageManager: declaredManager,
    inferredPackageManager,
    packageManagerLockfileStatus,
    stagedLockfiles: lockfiles,
    nodeEngine: typeof engines.node === "string" ? cleanText(engines.node) : null,
    scripts: scriptNames.slice(0, MAX_REPORTED_SCRIPTS),
    lifecycleScripts,
    dependencyCount,
    dependencies,
    dependenciesTruncated: dependencyCount > dependencies.length,
    scriptsTruncated: scriptNames.length > MAX_REPORTED_SCRIPTS,
    warnings: warnings.length >= MAX_WARNINGS ? [...warnings, "Additional warnings omitted."] : warnings,
  };
}
