import { constants } from "node:fs";
import { homedir } from "node:os";
import { lstat, open, opendir, realpath, stat } from "node:fs/promises";
import path from "node:path";

const MAX_MANIFEST_FILES = 500;
const MAX_MANIFEST_DIRECTORY_ENTRIES = 2_000;
const MAX_DISCOVERY_LOCATIONS = 32;
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_BUILD_VERSION_BYTES = 64 * 1024;
const MAX_INSTALLATION_JOURNAL_BYTES = 8 * 1024 * 1024;
const MAX_INSTALLATION_JOURNAL_LINES = 10_000;

export type UnrealHostPlatform = "win32" | "darwin" | "linux";

export interface UnrealEngineInstallation {
  readonly root: string;
  readonly editorExecutable: string;
  readonly version: string;
  readonly majorVersion: number;
  readonly minorVersion: number;
  readonly patchVersion: number;
  readonly changelist: number | null;
  readonly appName: string;
  readonly sourcePath: string;
  readonly sourceKind: "legacy_manifest" | "v2_installation_journal";
}

export type UnrealEngineDiscoveryWarningCode =
  | "manifest_directory_unavailable"
  | "manifest_limit_reached"
  | "manifest_unreadable"
  | "manifest_invalid"
  | "install_location_invalid"
  | "engine_root_unavailable"
  | "build_version_invalid"
  | "editor_executable_missing"
  | "installation_journal_unavailable"
  | "installation_journal_invalid"
  | "installation_journal_limit_reached";

export interface UnrealEngineDiscoveryWarning {
  readonly code: UnrealEngineDiscoveryWarningCode;
  readonly path: string;
}

export interface UnrealEngineDiscoveryResult {
  readonly installations: readonly UnrealEngineInstallation[];
  readonly warnings: readonly UnrealEngineDiscoveryWarning[];
}

export interface UnrealEngineDiscoveryOptions {
  readonly manifestDirectories: readonly string[];
  readonly platform?: UnrealHostPlatform;
  readonly maxManifestFiles?: number;
  readonly maxDirectoryEntries?: number;
  readonly installationJournalFiles?: readonly string[];
  readonly maxJournalLines?: number;
}


/**
 * Return the conventional Epic Games Launcher manifest directory for the
 * current platform. Linux is intentionally omitted: source-built Unreal
 * installations are not registered in a single stable launcher manifest
 * location, and guessing one would produce unreliable discovery.
 */
export function getDefaultUnrealEngineManifestDirectories(
  platform: UnrealHostPlatform = process.platform as UnrealHostPlatform,
  environment: Readonly<Record<string, string | undefined>> = process.env,
  homeDirectory = homedir(),
): readonly string[] {
  if (platform === "win32") {
    const programData = environment.ProgramData ?? "C:\\ProgramData";
    if (!path.win32.isAbsolute(programData)) return [];
    return [path.win32.join(programData, "Epic", "EpicGamesLauncher", "Data", "Manifests")];
  }
  if (platform === "darwin") {
    return [path.join(homeDirectory, "Library", "Application Support", "Epic", "EpicGamesLauncher", "Data", "Manifests")];
  }
  return [];
}


/**
 * Return the conventional Epic Launcher v2 installation journal path. The
 * launcher writes append-only JSONL records here; callers may also supply
 * custom paths for portable or source-managed installations.
 */
export function getDefaultUnrealEngineInstallationJournalFiles(
  platform: UnrealHostPlatform = process.platform as UnrealHostPlatform,
  environment: Readonly<Record<string, string | undefined>> = process.env,
  homeDirectory = homedir(),
): readonly string[] {
  if (platform === "win32") {
    const localAppData = environment.LOCALAPPDATA;
    if (!localAppData || !path.win32.isAbsolute(localAppData)) return [];
    return [path.win32.join(localAppData, "com.epicgames.eglv2", "installations.jsonl")];
  }
  if (platform === "darwin") {
    if (!path.isAbsolute(homeDirectory)) return [];
    return [path.join(homeDirectory, "Library", "Application Support", "com.epicgames.eglv2", "installations.jsonl")];
  }
  if (platform === "linux") {
    if (!path.isAbsolute(homeDirectory)) return [];
    return [path.join(homeDirectory, ".local", "share", "com.epicgames.eglv2", "installations.jsonl")];
  }
  return [];
}

interface EpicInstallManifest {
  readonly AppName?: unknown;
  readonly InstallLocation?: unknown;
}

interface BuildVersion {
  readonly MajorVersion?: unknown;
  readonly MinorVersion?: unknown;
  readonly PatchVersion?: unknown;
  readonly Changelist?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSamePath(left: string, right: string): boolean {
  return path.relative(left, right) === "" && path.relative(right, left) === "";
}

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative));
}

function editorRelativePath(platform: UnrealHostPlatform): string {
  switch (platform) {
    case "win32":
      return path.join("Engine", "Binaries", "Win64", "UnrealEditor.exe");
    case "darwin":
      return path.join("Engine", "Binaries", "Mac", "UnrealEditor.app", "Contents", "MacOS", "UnrealEditor");
    case "linux":
      return path.join("Engine", "Binaries", "Linux", "UnrealEditor");
  }
}

async function readBoundedRegularFile(
  filePath: string,
  maxBytes: number,
): Promise<string | null> {
  let before;
  try {
    before = await lstat(filePath);
  } catch {
    return null;
  }
  if (!before.isFile() || before.isSymbolicLink() || before.size > maxBytes) return null;

  let handle;
  try {
    handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.size > maxBytes
    ) return null;

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let position = 0;
    while (totalBytes <= maxBytes) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1 - totalBytes));
      const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, position);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) return null;
      chunks.push(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    const after = await handle.stat();
    if (
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.size !== opened.size ||
      totalBytes !== opened.size
    ) return null;
    return Buffer.concat(chunks, totalBytes).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function inspectInstallationRecord(
  manifest: EpicInstallManifest,
  sourcePath: string,
  sourceKind: UnrealEngineInstallation["sourceKind"],
  platform: UnrealHostPlatform,
): Promise<
  | { readonly ok: true; readonly installation: UnrealEngineInstallation }
  | { readonly ok: false; readonly warning: UnrealEngineDiscoveryWarning }
> {
  if (
    typeof manifest.AppName !== "string" ||
    !/^UE_[0-9]+\.[0-9]+(?:\.[0-9]+)?$/.test(manifest.AppName) ||
    typeof manifest.InstallLocation !== "string" ||
    !path.isAbsolute(manifest.InstallLocation)
  ) {
    return { ok: false, warning: { code: "install_location_invalid", path: sourcePath } };
  }

  let root: string;
  try {
    const rootInfo = await lstat(manifest.InstallLocation);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      return { ok: false, warning: { code: "engine_root_unavailable", path: manifest.InstallLocation } };
    }
    root = await realpath(manifest.InstallLocation);
    if (!isSamePath(path.resolve(manifest.InstallLocation), root)) {
      return { ok: false, warning: { code: "engine_root_unavailable", path: manifest.InstallLocation } };
    }
    const canonicalInfo = await stat(root);
    if (!canonicalInfo.isDirectory()) {
      return { ok: false, warning: { code: "engine_root_unavailable", path: manifest.InstallLocation } };
    }
  } catch {
    return { ok: false, warning: { code: "engine_root_unavailable", path: manifest.InstallLocation } };
  }

  const buildVersionPath = path.join(root, "Engine", "Build", "Build.version");
  try {
    const canonicalBuildVersionPath = await realpath(buildVersionPath);
    if (!isWithinRoot(root, canonicalBuildVersionPath)) {
      return { ok: false, warning: { code: "build_version_invalid", path: buildVersionPath } };
    }
  } catch {
    return { ok: false, warning: { code: "build_version_invalid", path: buildVersionPath } };
  }
  const buildVersionText = await readBoundedRegularFile(buildVersionPath, MAX_BUILD_VERSION_BYTES);
  if (buildVersionText === null) {
    return { ok: false, warning: { code: "build_version_invalid", path: buildVersionPath } };
  }

  let buildValue: unknown;
  try {
    buildValue = JSON.parse(buildVersionText);
  } catch {
    return { ok: false, warning: { code: "build_version_invalid", path: buildVersionPath } };
  }
  if (!isRecord(buildValue)) {
    return { ok: false, warning: { code: "build_version_invalid", path: buildVersionPath } };
  }

  const major = buildValue.MajorVersion;
  const minor = buildValue.MinorVersion;
  const patch = buildValue.PatchVersion;
  const changelist = buildValue.Changelist;
  const appVersion = /^UE_([0-9]+)\.([0-9]+)(?:\.[0-9]+)?$/.exec(manifest.AppName);
  if (
    !Number.isSafeInteger(major) || (major as number) < 1 ||
    !Number.isSafeInteger(minor) || (minor as number) < 0 ||
    !Number.isSafeInteger(patch) || (patch as number) < 0 ||
    (changelist !== undefined && (!Number.isSafeInteger(changelist) || (changelist as number) < 0)) ||
    !appVersion ||
    Number(appVersion[1]) !== major ||
    Number(appVersion[2]) !== minor
  ) {
    return { ok: false, warning: { code: "build_version_invalid", path: buildVersionPath } };
  }

  const editorExecutable = path.join(root, editorRelativePath(platform));
  let canonicalEditorExecutable: string;
  try {
    const editorInfo = await lstat(editorExecutable);
    if (!editorInfo.isFile() || editorInfo.isSymbolicLink()) {
      return { ok: false, warning: { code: "editor_executable_missing", path: editorExecutable } };
    }
    canonicalEditorExecutable = await realpath(editorExecutable);
    if (!isWithinRoot(root, canonicalEditorExecutable)) {
      return { ok: false, warning: { code: "editor_executable_missing", path: editorExecutable } };
    }
  } catch {
    return { ok: false, warning: { code: "editor_executable_missing", path: editorExecutable } };
  }

  return {
    ok: true,
    installation: {
      root,
      editorExecutable: canonicalEditorExecutable,
      version: `${major}.${minor}.${patch}`,
      majorVersion: major as number,
      minorVersion: minor as number,
      patchVersion: patch as number,
      changelist: typeof changelist === "number" ? changelist : null,
      appName: manifest.AppName,
      sourcePath,
      sourceKind,
    },
  };
}

async function inspectInstallation(
  manifestPath: string,
  platform: UnrealHostPlatform,
): Promise<
  | { readonly ok: true; readonly installation: UnrealEngineInstallation }
  | { readonly ok: false; readonly warning: UnrealEngineDiscoveryWarning }
> {
  const manifestText = await readBoundedRegularFile(manifestPath, MAX_MANIFEST_BYTES);
  if (manifestText === null) {
    return { ok: false, warning: { code: "manifest_unreadable", path: manifestPath } };
  }
  let parsedManifest: unknown;
  try {
    parsedManifest = JSON.parse(manifestText);
  } catch {
    return { ok: false, warning: { code: "manifest_invalid", path: manifestPath } };
  }
  if (!isRecord(parsedManifest)) {
    return { ok: false, warning: { code: "manifest_invalid", path: manifestPath } };
  }
  return inspectInstallationRecord(parsedManifest as EpicInstallManifest, manifestPath, "legacy_manifest", platform);
}

interface EpicInstallationJournalRecord {
  readonly installationId?: unknown;
  readonly complete?: unknown;
  readonly deleted?: unknown;
  readonly dir?: unknown;
  readonly artifactId?: unknown;
  readonly platform?: unknown;
}

function journalPlatformMatches(value: unknown, platform: UnrealHostPlatform): boolean {
  if (value === undefined) return true;
  if (typeof value !== "string") return false;
  const normalized = value.toLowerCase();
  const accepted = platform === "win32"
    ? ["windows", "win32"]
    : platform === "darwin"
      ? ["mac", "macos", "darwin"]
      : ["linux"];
  return accepted.includes(normalized);
}

async function inspectInstallationJournal(
  journalPath: string,
  platform: UnrealHostPlatform,
  maxLines: number,
): Promise<{
  readonly installations: readonly UnrealEngineInstallation[];
  readonly warnings: readonly UnrealEngineDiscoveryWarning[];
}> {
  const journalText = await readBoundedRegularFile(journalPath, MAX_INSTALLATION_JOURNAL_BYTES);
  if (journalText === null) {
    return {
      installations: [],
      warnings: [{ code: "installation_journal_unavailable", path: journalPath }],
    };
  }

  const lines = journalText.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length > maxLines) {
    return {
      installations: [],
      warnings: [{ code: "installation_journal_limit_reached", path: journalPath }],
    };
  }
  if (lines.length === 0) {
    return {
      installations: [],
      warnings: [{ code: "installation_journal_invalid", path: journalPath }],
    };
  }

  let header: unknown;
  try {
    header = JSON.parse(lines[0].replace(/^\uFEFF/, ""));
  } catch {
    return {
      installations: [],
      warnings: [{ code: "installation_journal_invalid", path: journalPath }],
    };
  }
  if (!isRecord(header) || header.version !== 1) {
    return {
      installations: [],
      warnings: [{ code: "installation_journal_invalid", path: journalPath }],
    };
  }

  const latestComplete = new Map<string, EpicInstallationJournalRecord>();
  const warnings: UnrealEngineDiscoveryWarning[] = [];
  for (const line of lines.slice(1)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      warnings.push({ code: "installation_journal_invalid", path: journalPath });
      continue;
    }
    if (!isRecord(parsed)) {
      warnings.push({ code: "installation_journal_invalid", path: journalPath });
      continue;
    }
    const record = parsed as EpicInstallationJournalRecord;
    if (typeof record.installationId !== "string" || !/^[A-Fa-f0-9]{32}$/.test(record.installationId)) {
      warnings.push({ code: "installation_journal_invalid", path: journalPath });
      continue;
    }
    if (record.deleted === true) {
      latestComplete.delete(record.installationId);
    } else if (record.complete === true) {
      latestComplete.set(record.installationId, record);
    }
    // An incomplete update does not remove an earlier complete install. An
    // incomplete install after a deletion remains absent until completed.
  }

  const installations: UnrealEngineInstallation[] = [];
  for (const record of latestComplete.values()) {
    if (
      typeof record.artifactId !== "string" ||
      !/^UE_[0-9]+\.[0-9]+(?:\.[0-9]+)?$/.test(record.artifactId) ||
      typeof record.dir !== "string" ||
      !path.isAbsolute(record.dir) ||
      !journalPlatformMatches(record.platform, platform)
    ) {
      warnings.push({ code: "installation_journal_invalid", path: journalPath });
      continue;
    }
    const inspected = await inspectInstallationRecord({
      AppName: record.artifactId,
      InstallLocation: record.dir,
    }, journalPath, "v2_installation_journal", platform);
    if (!inspected.ok) {
      warnings.push(inspected.warning);
      continue;
    }
    installations.push(inspected.installation);
  }

  return { installations, warnings };
}


export type UnrealEngineAssociationResolution =
  | { readonly status: "missing"; readonly association: null; readonly matches: readonly [] }
  | { readonly status: "unmatched"; readonly association: string; readonly matches: readonly [] }
  | { readonly status: "matched"; readonly association: string; readonly matches: readonly [UnrealEngineInstallation] }
  | { readonly status: "ambiguous"; readonly association: string; readonly matches: readonly UnrealEngineInstallation[] };

/**
 * Resolve a project's EngineAssociation against detected launcher installs.
 * A major/minor association may match multiple side-by-side installs; a patch
 * association is exact. This is a lookup aid, not a project compatibility test.
 */
export function resolveUnrealEngineAssociation(
  association: string | null,
  installations: readonly UnrealEngineInstallation[],
): UnrealEngineAssociationResolution {
  if (association === null || association.trim().length === 0) {
    return { status: "missing", association: null, matches: [] };
  }

  const normalized = association.trim();
  const versionMatch = /^(?:UE_)?([0-9]+)\.([0-9]+)(?:\.([0-9]+))?$/.exec(normalized);
  if (!versionMatch) {
    return { status: "unmatched", association: normalized, matches: [] };
  }

  const major = Number(versionMatch[1]);
  const minor = Number(versionMatch[2]);
  const patch = versionMatch[3] === undefined ? null : Number(versionMatch[3]);
  const matches = installations.filter((installation) =>
    installation.majorVersion === major &&
    installation.minorVersion === minor &&
    (patch === null || installation.patchVersion === patch),
  );

  if (matches.length === 0) {
    return { status: "unmatched", association: normalized, matches: [] };
  }
  if (matches.length === 1) {
    return { status: "matched", association: normalized, matches: [matches[0]] };
  }
  return { status: "ambiguous", association: normalized, matches };
}

/**
 * Read-only discovery of Epic Launcher .item manifests beneath caller-supplied
 * manifest directories. It never launches an executable or mutates an install.
 * The caller is responsible for choosing trusted search directories.
 */
export async function discoverUnrealEngineInstallations(
  options: UnrealEngineDiscoveryOptions,
): Promise<UnrealEngineDiscoveryResult> {
  const platform = options.platform ?? process.platform as UnrealHostPlatform;
  if (platform !== "win32" && platform !== "darwin" && platform !== "linux") {
    throw new Error("Unsupported Unreal Engine host platform.");
  }
  const maxManifestFiles = options.maxManifestFiles ?? MAX_MANIFEST_FILES;
  if (!Number.isSafeInteger(maxManifestFiles) || maxManifestFiles < 1 || maxManifestFiles > MAX_MANIFEST_FILES) {
    throw new RangeError(`maxManifestFiles must be between 1 and ${MAX_MANIFEST_FILES}.`);
  }
  const maxDirectoryEntries = options.maxDirectoryEntries ?? MAX_MANIFEST_DIRECTORY_ENTRIES;
  if (!Number.isSafeInteger(maxDirectoryEntries) || maxDirectoryEntries < 1 || maxDirectoryEntries > MAX_MANIFEST_DIRECTORY_ENTRIES) {
    throw new RangeError(`maxDirectoryEntries must be between 1 and ${MAX_MANIFEST_DIRECTORY_ENTRIES}.`);
  }
  if (
    options.manifestDirectories.length > MAX_DISCOVERY_LOCATIONS ||
    (options.installationJournalFiles?.length ?? 0) > MAX_DISCOVERY_LOCATIONS
  ) {
    throw new RangeError(`At most ${MAX_DISCOVERY_LOCATIONS} discovery locations may be supplied per source type.`);
  }
  const maxJournalLines = options.maxJournalLines ?? MAX_INSTALLATION_JOURNAL_LINES;
  if (!Number.isSafeInteger(maxJournalLines) || maxJournalLines < 1 || maxJournalLines > MAX_INSTALLATION_JOURNAL_LINES) {
    throw new RangeError(`maxJournalLines must be between 1 and ${MAX_INSTALLATION_JOURNAL_LINES}.`);
  }

  const installations = new Map<string, UnrealEngineInstallation>();
  const warnings: UnrealEngineDiscoveryWarning[] = [];
  let manifestCount = 0;

  for (const directory of options.manifestDirectories) {
    let entries;
    try {
      const directoryInfo = await lstat(directory);
      if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
        warnings.push({ code: "manifest_directory_unavailable", path: directory });
        continue;
      }
      const canonicalDirectory = await realpath(directory);
      if (!isSamePath(path.resolve(directory), canonicalDirectory)) {
        warnings.push({ code: "manifest_directory_unavailable", path: directory });
        continue;
      }
      entries = await opendir(canonicalDirectory);
    } catch {
      warnings.push({ code: "manifest_directory_unavailable", path: directory });
      continue;
    }

    try {
      let directoryEntryCount = 0;
      for await (const entry of entries) {
        directoryEntryCount += 1;
        if (directoryEntryCount > maxDirectoryEntries) {
          warnings.push({ code: "manifest_limit_reached", path: directory });
          break;
        }
        if (!entry.name.toLowerCase().endsWith(".item") || !entry.isFile()) continue;
        manifestCount += 1;
        if (manifestCount > maxManifestFiles) {
          warnings.push({ code: "manifest_limit_reached", path: directory });
          break;
        }
        const manifestPath = path.join(directory, entry.name);
        const inspected = await inspectInstallation(manifestPath, platform);
        if (!inspected.ok) {
          warnings.push(inspected.warning);
          continue;
        }
        installations.set(inspected.installation.root, inspected.installation);
      }
    } catch {
      warnings.push({ code: "manifest_directory_unavailable", path: directory });
    }
  }

  for (const journalPath of options.installationJournalFiles ?? []) {
    const journal = await inspectInstallationJournal(journalPath, platform, maxJournalLines);
    warnings.push(...journal.warnings);
    for (const installation of journal.installations) {
      installations.set(installation.root, installation);
    }
  }

  return {
    installations: [...installations.values()].sort((a, b) =>
      a.majorVersion - b.majorVersion ||
      a.minorVersion - b.minorVersion ||
      a.patchVersion - b.patchVersion ||
      a.root.localeCompare(b.root),
    ),
    warnings,
  };
}


export interface UnrealDefaultEngineDiscoveryOptions {
  readonly platform?: UnrealHostPlatform;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory?: string;
  readonly maxManifestFiles?: number;
  readonly maxDirectoryEntries?: number;
  readonly maxJournalLines?: number;
}

export interface UnrealDefaultEngineDiscoveryResult extends UnrealEngineDiscoveryResult {
  /** Number of platform-default manifest directories and journal files attempted. */
  readonly scannedLocationCount: number;
}

/**
 * Discover Unreal installations using the conventional Epic Launcher locations
 * for the selected host. This includes legacy .item manifests and the v2 JSONL
 * installation journal. It remains read-only and never launches UnrealEditor.
 */
export async function discoverDefaultUnrealEngineInstallations(
  options: UnrealDefaultEngineDiscoveryOptions = {},
): Promise<UnrealDefaultEngineDiscoveryResult> {
  const platform = options.platform ?? process.platform as UnrealHostPlatform;
  if (platform !== "win32" && platform !== "darwin" && platform !== "linux") {
    throw new Error("Unsupported Unreal Engine host platform.");
  }
  const environment = options.environment ?? process.env;
  const homeDirectory = options.homeDirectory ?? homedir();
  const manifestDirectories = getDefaultUnrealEngineManifestDirectories(
    platform, environment, homeDirectory,
  );
  const installationJournalFiles = getDefaultUnrealEngineInstallationJournalFiles(
    platform, environment, homeDirectory,
  );
  const discovered = await discoverUnrealEngineInstallations({
    manifestDirectories,
    installationJournalFiles,
    platform,
    maxManifestFiles: options.maxManifestFiles,
    maxDirectoryEntries: options.maxDirectoryEntries,
    maxJournalLines: options.maxJournalLines,
  });
  return {
    ...discovered,
    scannedLocationCount: manifestDirectories.length + installationJournalFiles.length,
  };
}
