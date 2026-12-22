import { createHash } from "node:crypto";
import { selectLockedNpmArtifact } from "./npm-artifact-selection.js";
import { MAX_NPM_INSTALL_PLAN_PACKAGES } from "./npm-install-plan.js";
import { validateWorkspaceText } from "./workspace-path.js";

const ARTIFACT_DIRECTORY = ".engineering-director/artifacts";

export interface NpmOfflineArtifactReference {
  packageKey: string;
  sha256: string;
}

export interface OfflineNpmLockfile {
  lockfileVersion: 3;
  content: string;
  packageCount: number;
  artifacts: Array<{
    packageKey: string;
    sha256: string;
    relativePath: string;
  }>;
  sourceLockfileSha256: string;
  offlineLockfileSha256: string;
}

/**
 * Creates a disposable, v3-only npm lockfile that points exclusively to
 * locally staged tarballs. It does not download, verify, extract, or install
 * artifacts. Callers must supply references produced by the trusted artifact
 * verifier and write the matching bytes to the returned relative paths.
 */
export function createOfflineNpmLockfile(
  lockfileContent: string,
  artifactReferences: readonly NpmOfflineArtifactReference[],
): OfflineNpmLockfile {
  validateWorkspaceText(lockfileContent);

  let parsed: unknown;
  try {
    parsed = JSON.parse(lockfileContent);
  } catch {
    throw new Error("The npm lockfile is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("The npm lockfile must contain a JSON object.");
  }
  const lockfile = parsed as Record<string, unknown>;
  if (lockfile.lockfileVersion !== 3) {
    throw new Error("Offline artifact installation currently supports npm lockfile v3 only.");
  }
  if (typeof lockfile.packages !== "object" || lockfile.packages === null || Array.isArray(lockfile.packages)) {
    throw new Error("The npm lockfile packages map is invalid.");
  }
  const packages = lockfile.packages as Record<string, unknown>;
  const packageEntries = Object.keys(packages).filter((key) => key !== "").sort();
  if (packageEntries.length > MAX_NPM_INSTALL_PLAN_PACKAGES) {
    throw new Error(`Offline installation is capped at ${MAX_NPM_INSTALL_PLAN_PACKAGES} packages.`);
  }
  if (artifactReferences.length !== packageEntries.length) {
    throw new Error("Every locked package must have exactly one verified local artifact reference.");
  }

  const references = new Map<string, string>();
  for (const reference of artifactReferences) {
    if (
      typeof reference.packageKey !== "string" ||
      !/^[a-f0-9]{64}$/i.test(reference.sha256) ||
      references.has(reference.packageKey)
    ) {
      throw new Error("An offline artifact reference is malformed or duplicated.");
    }
    references.set(reference.packageKey, reference.sha256.toLowerCase());
  }

  const artifacts: OfflineNpmLockfile["artifacts"] = [];
  for (const packageKey of packageEntries) {
    const sha256 = references.get(packageKey);
    if (!sha256) {
      throw new Error("The offline artifact references do not cover every lockfile package.");
    }
    const entry = packages[packageKey];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error("An npm lockfile package entry is malformed.");
    }

    // Reuse the strict selector so package identity, registry URL, SRI metadata,
    // and package-key structure are validated before replacing the source URL.
    selectLockedNpmArtifact(lockfileContent, packageKey);
    (entry as Record<string, unknown>).resolved = `file:${ARTIFACT_DIRECTORY}/${sha256}.tgz`;
    artifacts.push({
      packageKey,
      sha256,
      relativePath: `${ARTIFACT_DIRECTORY}/${sha256}.tgz`,
    });
  }

  if (references.size !== packageEntries.length) {
    throw new Error("The offline artifact references contain unknown package keys.");
  }

  const content = `${JSON.stringify(lockfile, null, 2)}\n`;
  return {
    lockfileVersion: 3,
    content,
    packageCount: packageEntries.length,
    artifacts,
    sourceLockfileSha256: createHash("sha256").update(lockfileContent, "utf8").digest("hex"),
    offlineLockfileSha256: createHash("sha256").update(content, "utf8").digest("hex"),
  };
}
