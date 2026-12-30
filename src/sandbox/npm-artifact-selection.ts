import { verifyNpmArtifactIntegrity } from "./npm-integrity.js";
import { validateNpmTarballUrl } from "./npm-acquisition.js";
import { validateWorkspaceText } from "./workspace-path.js";

export interface LockedNpmArtifact {
  lockfileVersion: 2 | 3;
  packageKey: string;
  name: string;
  version: string;
  resolvedUrl: string;
  integrity: string;
  hasInstallScript: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidPackageKey(value: string): boolean {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 512 ||
    value.includes("\\") ||
    value.split("").some((character) => {
      const code = character.charCodeAt(0);
      return code <= 32 || code === 127;
    })
  ) {
    return false;
  }

  const segments = value.split("/");
  if (segments.some((segment) =>
    segment.length === 0 || segment === "." || segment === ".."
  )) {
    return false;
  }

  let index = 0;
  while (index < segments.length) {
    if (segments[index] !== "node_modules") return false;
    index += 1;
    if (index >= segments.length) return false;

    if (segments[index].startsWith("@")) {
      if (segments[index].length < 2 || index + 1 >= segments.length) return false;
      if (segments[index + 1] === "node_modules") return false;
      index += 2;
    } else {
      if (segments[index] === "node_modules") return false;
      index += 1;
    }

    if (index < segments.length && segments[index] !== "node_modules") return false;
  }
  return true;
}

/**
 * Selects one exact npm package entry from a lockfile that trusted code has
 * already fetched at an immutable commit SHA. The package key selects an entry;
 * it never supplies or overrides the tarball URL or integrity metadata.
 */
export function selectLockedNpmArtifact(
  lockfileContent: string,
  packageKey: string,
): LockedNpmArtifact {
  validateWorkspaceText(lockfileContent);

  if (!isValidPackageKey(packageKey)) {
    throw new Error("The npm lockfile package key is invalid.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(lockfileContent);
  } catch {
    throw new Error("The npm lockfile is not valid JSON.");
  }
  if (!isRecord(parsed)) {
    throw new Error("The npm lockfile must contain a JSON object.");
  }
  if (parsed.lockfileVersion !== 2 && parsed.lockfileVersion !== 3) {
    throw new Error("Only npm lockfile versions 2 and 3 are supported.");
  }
  if (!isRecord(parsed.packages) || !Object.hasOwn(parsed.packages, packageKey)) {
    throw new Error("The selected package key is not present in the npm lockfile.");
  }

  const entry: unknown = parsed.packages[packageKey];
  if (!isRecord(entry)) {
    throw new Error("The selected npm lockfile package entry is invalid.");
  }
  if (entry.link === true) {
    throw new Error("Local and linked npm packages cannot be acquired as registry tarballs.");
  }
  if (entry.link !== undefined && typeof entry.link !== "boolean") {
    throw new Error("The selected npm lockfile link flag is malformed.");
  }
  if (entry.hasInstallScript !== undefined && typeof entry.hasInstallScript !== "boolean") {
    throw new Error("The selected npm lockfile install-script flag is malformed.");
  }

  const name = entry.name;
  const version = entry.version;
  const resolved = entry.resolved;
  const integrity = entry.integrity;
  if (
    typeof name !== "string" || name.length === 0 || name.length > 214 ||
    typeof version !== "string" || version.length === 0 || version.length > 200 ||
    typeof resolved !== "string" || resolved.length > 2_048 ||
    typeof integrity !== "string" || integrity.length > 4_096
  ) {
    throw new Error("The selected npm package entry is missing required bounded metadata.");
  }
  if ([name, version].some((value) => value.split("").some((character) => {
    const code = character.charCodeAt(0);
    return code <= 32 || code === 127;
  }))) {
    throw new Error("The selected npm package name or version contains whitespace or control characters.");
  }

  const url = validateNpmTarballUrl(resolved);
  const metadataCheck = verifyNpmArtifactIntegrity(integrity, new Uint8Array([0]));
  if (metadataCheck.status === "missing" || metadataCheck.status === "malformed") {
    throw new Error(`The selected npm package integrity metadata is ${metadataCheck.status}.`);
  }
  if (metadataCheck.weak) {
    throw new Error("SHA-1-only package integrity is too weak for trusted acquisition.");
  }

  return {
    lockfileVersion: parsed.lockfileVersion,
    packageKey,
    name,
    version,
    resolvedUrl: url.href,
    integrity,
    hasInstallScript: entry.hasInstallScript === true,
  };
}
