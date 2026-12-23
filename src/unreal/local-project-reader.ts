import { constants } from "node:fs";
import {
  lstat,
  open,
  realpath,
  opendir,
} from "node:fs/promises";
import path from "node:path";
import { discoverUnrealProject, type UnrealProjectDiscoveryResult } from "./project-discovery.js";

const MAX_DESCRIPTOR_BYTES = 1024 * 1024;
const MAX_INVENTORY_ENTRIES = 100_000;
const MAX_INVENTORY_BYTES = 16 * 1024 * 1024;
const MAX_DIRECTORY_DEPTH = 64;
const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".vs",
  "Binaries",
  "DerivedDataCache",
  "Intermediate",
  "Saved",
]);

export interface ReadLocalUnrealProjectInput {
  /** A directory the user has explicitly selected and approved. */
  readonly approvedProjectRoot: string;
  /** Project-relative .uproject descriptor path. */
  readonly projectPath: string;
}

export type ReadLocalUnrealProjectResult =
  | {
      readonly ok: true;
      readonly discovery: Extract<UnrealProjectDiscoveryResult, { ok: true }>;
      readonly skippedSymlinks: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid_root"
        | "invalid_project_path"
        | "path_outside_root"
        | "symlink_rejected"
        | "not_regular_file"
        | "input_too_large"
        | "filesystem_error";
      readonly message: string;
    };

function safeRelativePath(value: string): string | null {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 1_024 ||
    value.startsWith("/") ||
    value.startsWith("\\\\") ||
    /^[a-zA-Z]:/.test(value) ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) return null;

  const normalized = value.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (segments.some((segment) =>
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment.includes(":") ||
    /[. ]$/.test(segment) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment)
  )) return null;

  return normalized;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function sameFileIdentity(
  first: { dev: number | bigint; ino: number | bigint },
  second: { dev: number | bigint; ino: number | bigint },
): boolean {
  return first.dev === second.dev && first.ino === second.ino;
}

async function assertContainedPath(
  root: string,
  relativePath: string,
  expectedKind: "file" | "directory",
): Promise<{ absolutePath: string; stat: Awaited<ReturnType<typeof lstat>> }> {
  const safe = safeRelativePath(relativePath);
  if (!safe) throw new Error("INVALID_PROJECT_PATH");

  let current = root;
  const segments = safe.split("/");
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]!);
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error("SYMLINK_REJECTED");

    const isFinal = index === segments.length - 1;
    if (!isFinal && !info.isDirectory()) throw new Error("NOT_DIRECTORY");
    if (isFinal && expectedKind === "file" && !info.isFile()) {
      throw new Error("NOT_REGULAR_FILE");
    }
    if (isFinal && expectedKind === "directory" && !info.isDirectory()) {
      throw new Error("NOT_DIRECTORY");
    }

    const canonical = await realpath(current);
    if (!isInsideRoot(root, canonical)) throw new Error("PATH_OUTSIDE_ROOT");
  }

  const info = await lstat(current);
  return { absolutePath: current, stat: info };
}

async function readDescriptorSafely(
  root: string,
  projectPath: string,
): Promise<string> {
  const resolved = await assertContainedPath(root, projectPath, "file");
  if (resolved.stat.size > MAX_DESCRIPTOR_BYTES) throw new Error("INPUT_TOO_LARGE");

  const noFollow = constants.O_NOFOLLOW ?? 0;
  const handle = await open(resolved.absolutePath, constants.O_RDONLY | noFollow);
  try {
    const openedStat = await handle.stat();
    if (
      !openedStat.isFile() ||
      !sameFileIdentity(resolved.stat, openedStat) ||
      openedStat.size > MAX_DESCRIPTOR_BYTES
    ) throw new Error("FILE_CHANGED_DURING_OPEN");

    if (openedStat.size !== resolved.stat.size) {
      throw new Error("FILE_CHANGED_DURING_OPEN");
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let position = 0;
    while (totalBytes <= MAX_DESCRIPTOR_BYTES) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, MAX_DESCRIPTOR_BYTES + 1 - totalBytes));
      const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, position);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > MAX_DESCRIPTOR_BYTES) throw new Error("INPUT_TOO_LARGE");
      chunks.push(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }

    const afterReadStat = await handle.stat();
    if (
      !sameFileIdentity(openedStat, afterReadStat) ||
      afterReadStat.size !== openedStat.size ||
      totalBytes !== openedStat.size
    ) throw new Error("FILE_CHANGED_DURING_READ");

    return Buffer.concat(chunks, totalBytes).toString("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * Reads a bounded Unreal project inventory beneath a user-approved root.
 *
 * Symlinks/junctions are never traversed. The .uproject descriptor is opened
 * without following links where the host supports O_NOFOLLOW, then checked
 * against the lstat identity observed before opening. This is defense in depth,
 * not a substitute for OS-level sandboxing or a race-free openat-style API.
 * No files are modified and no processes are started.
 */
export async function readLocalUnrealProject(
  input: ReadLocalUnrealProjectInput,
): Promise<ReadLocalUnrealProjectResult> {
  const projectPath = safeRelativePath(input.projectPath);
  if (!projectPath || !projectPath.toLowerCase().endsWith(".uproject")) {
    return {
      ok: false,
      reason: "invalid_project_path",
      message: "The project descriptor must be a safe project-relative .uproject path.",
    };
  }

  let root: string;
  try {
    // Inspect the caller-supplied path before canonicalization. Calling realpath
    // first would erase evidence that the selected root itself was a symlink.
    const suppliedRoot = path.resolve(input.approvedProjectRoot);
    const suppliedRootStat = await lstat(suppliedRoot);
    if (!suppliedRootStat.isDirectory() || suppliedRootStat.isSymbolicLink()) {
      return { ok: false, reason: "invalid_root", message: "The approved project root must be a real directory." };
    }
    root = await realpath(suppliedRoot);
  } catch {
    return { ok: false, reason: "invalid_root", message: "The approved project root is unavailable." };
  }

  const skippedSymlinks: string[] = [];
  const files: string[] = [];
  let visitedEntries = 0;
  let inventoryBytes = 0;

  const walk = async (directory: string, relativeDirectory: string, depth: number): Promise<void> => {
    if (depth > MAX_DIRECTORY_DEPTH) throw new Error("INPUT_TOO_LARGE");

    const canonicalDirectory = await realpath(directory);
    if (!isInsideRoot(root, canonicalDirectory)) throw new Error("PATH_OUTSIDE_ROOT");

    const handle = await opendir(directory);
    try {
      for await (const entry of handle) {
        const relativePath = relativeDirectory
          ? `${relativeDirectory}/${entry.name}`
          : entry.name;
        if (!safeRelativePath(relativePath)) throw new Error("INVALID_PROJECT_PATH");

        visitedEntries += 1;
        inventoryBytes += Buffer.byteLength(relativePath, "utf8");
        if (
          visitedEntries > MAX_INVENTORY_ENTRIES ||
          inventoryBytes > MAX_INVENTORY_BYTES
        ) throw new Error("INPUT_TOO_LARGE");

        const absolutePath = path.join(directory, entry.name);
        const info = await lstat(absolutePath);

        if (info.isSymbolicLink() || entry.isSymbolicLink()) {
          skippedSymlinks.push(relativePath);
          continue;
        }

        if (info.isDirectory()) {
          if (IGNORED_DIRECTORIES.has(entry.name)) continue;
          const canonicalChild = await realpath(absolutePath);
          if (!isInsideRoot(root, canonicalChild)) throw new Error("PATH_OUTSIDE_ROOT");
          await walk(absolutePath, relativePath, depth + 1);
          continue;
        }

        if (info.isFile()) files.push(relativePath);
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
  };

  try {
    const descriptorText = await readDescriptorSafely(root, projectPath);
    await walk(root, "", 0);
    files.sort((a, b) => a.localeCompare(b));
    skippedSymlinks.sort((a, b) => a.localeCompare(b));
    const discovery = discoverUnrealProject({ projectPath, descriptorText, files });
    if (!discovery.ok) {
      return {
        ok: false,
        reason: discovery.reason === "input_too_large" ? "input_too_large" : "invalid_project_path",
        message: discovery.message,
      };
    }
    return { ok: true, discovery, skippedSymlinks };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "SYMLINK_REJECTED") {
      return { ok: false, reason: "symlink_rejected", message: "A project path component is a symbolic link or junction." };
    }
    if (code === "PATH_OUTSIDE_ROOT") {
      return { ok: false, reason: "path_outside_root", message: "A resolved project path escaped the approved root." };
    }
    if (code === "NOT_REGULAR_FILE") {
      return { ok: false, reason: "not_regular_file", message: "The project descriptor is not a regular file." };
    }
    if (code === "INPUT_TOO_LARGE") {
      return { ok: false, reason: "input_too_large", message: "The project inventory or descriptor exceeds its configured size limit." };
    }
    if (code === "INVALID_PROJECT_PATH") {
      return { ok: false, reason: "invalid_project_path", message: "The project descriptor path is invalid." };
    }
    return { ok: false, reason: "filesystem_error", message: "The project could not be read safely from the approved root." };
  }
}
