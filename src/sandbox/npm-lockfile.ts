import { validateWorkspaceText } from "./workspace-path.js";

export const MAX_NPM_LOCKFILE_PACKAGES = 5_000;
export const MAX_REPORTED_LOCKFILE_PACKAGES = 100;
const MAX_REPORTED_ORIGINS = 20;
const MAX_WARNINGS = 20;
const MAX_LABEL_LENGTH = 200;
const DEFAULT_NPM_REGISTRY_HOST = "registry.npmjs.org";

export interface NpmLockfileReport {
  status: "analyzed" | "unsupported" | "invalid";
  lockfileVersion: number | null;
  packageCount: number;
  resolvedPackageCount: number;
  missingIntegrityCount: number;
  malformedIntegrityCount: number;
  weakIntegrityCount: number;
  installScriptPackageCount: number;
  linkedPackageCount: number;
  unsafeSourceCount: number;
  externalRegistryOriginCount: number;
  externalRegistryOrigins: string[];
  packages: Array<{
    name: string | null;
    version: string | null;
    source: "npm-registry" | "external-https" | "non-https" | "invalid-url" | "missing";
    integrity: "strong" | "weak-sha1" | "missing" | "malformed";
    hasInstallScript: boolean;
  }>;
  packagesTruncated: boolean;
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanLabel(value: string): string {
  return value.split("").map((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? " " : character;
  }).join("").slice(0, MAX_LABEL_LENGTH);
}

function validIntegrity(value: string): { valid: boolean; weak: boolean } {
  const expectedBytes: Record<string, number> = {
    sha1: 20,
    sha256: 32,
    sha384: 48,
    sha512: 64,
  };
  const strength: Record<string, number> = {
    sha1: 1,
    sha256: 2,
    sha384: 3,
    sha512: 4,
  };
  const tokens = value.trim().split(/\s+/);
  if (tokens.length === 0) return { valid: false, weak: false };

  let strongest = "sha1";
  for (const token of tokens) {
    const match = /^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/]+={0,2})$/.exec(token);
    if (!match) return { valid: false, weak: false };
    const [, algorithm, encodedDigest] = match;
    const digest = Buffer.from(encodedDigest, "base64");
    if (digest.length !== expectedBytes[algorithm] || digest.toString("base64") !== encodedDigest) {
      return { valid: false, weak: false };
    }
    if (strength[algorithm] > strength[strongest]) strongest = algorithm;
  }
  return { valid: true, weak: strongest === "sha1" };
}
function classifySource(value: unknown): {
  source: NpmLockfileReport["packages"][number]["source"];
  origin: string | null;
} {
  if (typeof value !== "string" || value.length === 0) {
    return { source: "missing", origin: null };
  }
  try {
    const url = new URL(value);
    if (url.username || url.password) {
      return { source: "invalid-url", origin: null };
    }
    if (url.protocol !== "https:") {
      return { source: "non-https", origin: null };
    }
    const origin = url.origin;
    return {
      source: url.hostname.toLowerCase() === DEFAULT_NPM_REGISTRY_HOST &&
        (url.port === "" || url.port === "443")
        ? "npm-registry"
        : "external-https",
      origin,
    };
  } catch {
    return { source: "invalid-url", origin: null };
  }
}

function emptyReport(
  status: "unsupported" | "invalid",
  warning: string,
): NpmLockfileReport {
  return {
    status,
    lockfileVersion: null,
    packageCount: 0,
    resolvedPackageCount: 0,
    missingIntegrityCount: 0,
    malformedIntegrityCount: 0,
    weakIntegrityCount: 0,
    installScriptPackageCount: 0,
    linkedPackageCount: 0,
    unsafeSourceCount: 0,
    externalRegistryOriginCount: 0,
    externalRegistryOrigins: [],
    packages: [],
    packagesTruncated: false,
    warnings: [warning],
  };
}

/**
 * Inspects npm package-lock v2/v3 metadata only. It never downloads packages,
 * resolves dependencies, or executes package lifecycle code.
 */
export function analyzeNpmLockfile(content: string): NpmLockfileReport {
  validateWorkspaceText(content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return emptyReport("invalid", "npm lockfile is not valid JSON.");
  }
  if (!isRecord(parsed)) {
    return emptyReport("invalid", "npm lockfile must contain a JSON object.");
  }

  const version = parsed.lockfileVersion;
  if (version !== 2 && version !== 3) {
    return emptyReport("unsupported", "Only npm lockfile versions 2 and 3 are supported for analysis.");
  }
  if (!isRecord(parsed.packages)) {
    return emptyReport("unsupported", "The lockfile has no packages map. Legacy dependency-tree lockfiles are not supported.");
  }

  const entries = Object.entries(parsed.packages).filter(([path]) => path !== "");
  if (entries.length > MAX_NPM_LOCKFILE_PACKAGES) {
    return emptyReport("unsupported", `The lockfile contains more than ${MAX_NPM_LOCKFILE_PACKAGES} package entries; analysis is capped.`);
  }

  const warnings: string[] = [];
  const addWarning = (message: string) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(message);
  };
  let resolvedPackageCount = 0;
  let missingIntegrityCount = 0;
  let malformedIntegrityCount = 0;
  let weakIntegrityCount = 0;
  let installScriptPackageCount = 0;
  let linkedPackageCount = 0;
  let unsafeSourceCount = 0;
  const origins = new Set<string>();
  const packages: NpmLockfileReport["packages"] = [];

  for (const [, raw] of entries) {
    if (!isRecord(raw)) {
      unsafeSourceCount += 1;
      addWarning("One or more package entries are not objects.");
      continue;
    }

    const linked = raw.link === true;
    if (linked) linkedPackageCount += 1;
    const hasInstallScript = raw.hasInstallScript === true;
    if (hasInstallScript) installScriptPackageCount += 1;

    const resolved = classifySource(raw.resolved);
    if (resolved.source !== "missing") resolvedPackageCount += 1;
    if (resolved.source === "non-https" || resolved.source === "invalid-url") {
      unsafeSourceCount += 1;
    } else if (resolved.source === "external-https" && resolved.origin) {
      origins.add(resolved.origin);
    }

    let integrity: NpmLockfileReport["packages"][number]["integrity"] = "missing";
    if (typeof raw.integrity === "string") {
      const checked = validIntegrity(raw.integrity);
      if (!checked.valid) {
        integrity = "malformed";
        if (!linked) malformedIntegrityCount += 1;
      } else if (checked.weak) {
        integrity = "weak-sha1";
        if (!linked) weakIntegrityCount += 1;
      } else {
        integrity = "strong";
      }
    } else if (!linked) {
      missingIntegrityCount += 1;
    }

    if (resolved.source === "missing" && !linked) {
      addWarning("One or more package entries have no resolved tarball URL.");
    }
    if (integrity === "missing" && !linked) {
      addWarning("One or more package entries have no integrity hash.");
    } else if (integrity === "malformed" && !linked) {
      addWarning("One or more package entries have malformed integrity metadata.");
    } else if (integrity === "weak-sha1" && !linked) {
      addWarning("One or more package entries rely on SHA-1 integrity metadata.");
    }
    if (resolved.source === "non-https" || resolved.source === "invalid-url") {
      addWarning("One or more package entries use a non-HTTPS or invalid tarball source.");
    }
    if (resolved.source === "external-https") {
      addWarning("One or more package entries use a registry or host other than registry.npmjs.org; explicit review is required.");
    }
    if (linked) addWarning("The lockfile contains linked/local package entries.");
    if (hasInstallScript) addWarning("One or more locked packages declare install scripts; do not execute them during provisioning.");

    if (packages.length < MAX_REPORTED_LOCKFILE_PACKAGES) {
      packages.push({
        name: typeof raw.name === "string" ? cleanLabel(raw.name) : null,
        version: typeof raw.version === "string" ? cleanLabel(raw.version) : null,
        source: resolved.source,
        integrity,
        hasInstallScript,
      });
    }
  }

  if (origins.size > 0) {
    addWarning("Non-default HTTPS package origins were found. They are reported for review and are not implicitly trusted.");
  }

  return {
    status: "analyzed",
    lockfileVersion: version,
    packageCount: entries.length,
    resolvedPackageCount,
    missingIntegrityCount,
    malformedIntegrityCount,
    weakIntegrityCount,
    installScriptPackageCount,
    linkedPackageCount,
    unsafeSourceCount,
    externalRegistryOriginCount: origins.size,
    externalRegistryOrigins: [...origins].sort().slice(0, MAX_REPORTED_ORIGINS),
    packages,
    packagesTruncated: entries.length > packages.length,
    warnings: warnings.length >= MAX_WARNINGS
      ? [...warnings, "Additional warnings omitted."]
      : warnings,
  };
}
