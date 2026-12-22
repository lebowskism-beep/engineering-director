import { createHash } from "node:crypto";
import { entries } from "tar";
import { MAX_NPM_ARTIFACT_BYTES } from "./npm-integrity.js";

export const MAX_NPM_TARBALL_EXPANDED_BYTES = 100 * 1024 * 1024;
export const MAX_NPM_TARBALL_ENTRIES = 10_000;
export const MAX_NPM_TARBALL_PATH_LENGTH = 1_024;
export const MAX_NPM_TARBALL_PATH_DEPTH = 64;
export const MAX_NPM_TARBALL_DECOMPRESSION_RATIO = 100;
export const MAX_NPM_TARBALL_META_BYTES = 64 * 1024;

export interface NpmTarballPreflightOptions {
  maxExpandedBytes?: number;
  maxEntries?: number;
  maxPathLength?: number;
  maxPathDepth?: number;
  maxDecompressionRatio?: number;
  maxMetaEntryBytes?: number;
}

export interface NpmTarballPreflightReport {
  packageName: string;
  packageVersion: string;
  sha256: string;
  compressedBytes: number;
  expandedBytes: number;
  expandedFileBytes: number;
  entryCount: number;
  fileCount: number;
  directoryCount: number;
  maxPathDepth: number;
}

type EntryKind = "file" | "directory";

class NpmTarballPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NpmTarballPreflightError";
  }
}

function reject(message: string): never {
  throw new NpmTarballPreflightError(message);
}

function boundedInteger(
  name: string,
  requested: number | undefined,
  maximum: number,
): number {
  const value = requested ?? maximum;
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new Error(`${name} must be a positive integer no greater than ${maximum}.`);
  }
  return value;
}

function boundedRatio(requested: number | undefined): number {
  const value = requested ?? MAX_NPM_TARBALL_DECOMPRESSION_RATIO;
  if (!Number.isFinite(value) || value <= 0 || value > MAX_NPM_TARBALL_DECOMPRESSION_RATIO) {
    throw new Error(
      `maxDecompressionRatio must be positive and no greater than ${MAX_NPM_TARBALL_DECOMPRESSION_RATIO}.`,
    );
  }
  return value;
}

async function decompressBounded(
  compressed: Uint8Array,
  maxExpandedBytes: number,
): Promise<Uint8Array> {
  let expandedBytes = 0;
  let exceeded = false;
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(compressed);
      controller.close();
    },
  });
  const gzipTransform = new DecompressionStream("gzip") as unknown as TransformStream<
    Uint8Array,
    Uint8Array
  >;
  const bounded = input
    .pipeThrough(gzipTransform)
    .pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        expandedBytes += chunk.byteLength;
        if (expandedBytes > maxExpandedBytes) {
          exceeded = true;
          throw new Error("expanded-size-limit");
        }
        controller.enqueue(chunk);
      },
    }));

  try {
    const bytes = new Uint8Array(await new Response(bounded).arrayBuffer());
    return bytes;
  } catch {
    if (exceeded) {
      throw new NpmTarballPreflightError(
        `The npm tarball expands beyond the ${maxExpandedBytes}-byte safety limit.`,
      );
    }
    throw new NpmTarballPreflightError("The npm tarball is not a valid, complete gzip stream.");
  }
}

function validateEntryPath(
  path: string,
  type: "File" | "Directory",
  maxPathLength: number,
  maxPathDepth: number,
): { normalized: string; depth: number } {
  if (
    path.length === 0 ||
    path.length > maxPathLength ||
    path.startsWith("/") ||
    path.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(path)
  ) {
    reject("The npm tarball contains an absolute, oversized, or invalid entry path.");
  }

  const normalized = type === "Directory" ? path.replace(/\/+$/, "") : path;
  if (!normalized || (type === "File" && normalized !== path)) {
    reject("The npm tarball contains a malformed entry path.");
  }

  const segments = normalized.split("/");
  if (
    segments[0] !== "package" ||
    segments.length > maxPathDepth ||
    segments.some((segment) =>
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      segment.includes(":")
    )
  ) {
    reject("The npm tarball contains a path outside package/ or a traversal segment.");
  }

  return { normalized, depth: segments.length };
}

/**
 * Preflights one verified npm tarball without extracting it.
 * Only regular files and directories under package/ are accepted.
 */
export async function inspectNpmTarball(
  compressed: Uint8Array,
  options: NpmTarballPreflightOptions = {},
): Promise<NpmTarballPreflightReport> {
  if (
    compressed.byteLength === 0 ||
    compressed.byteLength > MAX_NPM_ARTIFACT_BYTES
  ) {
    throw new Error("The npm tarball is empty or exceeds the 50 MiB compressed artifact limit.");
  }
  if (compressed[0] !== 0x1f || compressed[1] !== 0x8b) {
    throw new Error("The npm package artifact is not a gzip-compressed tarball.");
  }

  const maxExpandedBytes = boundedInteger(
    "maxExpandedBytes",
    options.maxExpandedBytes,
    MAX_NPM_TARBALL_EXPANDED_BYTES,
  );
  const maxEntries = boundedInteger(
    "maxEntries",
    options.maxEntries,
    MAX_NPM_TARBALL_ENTRIES,
  );
  const maxPathLength = boundedInteger(
    "maxPathLength",
    options.maxPathLength,
    MAX_NPM_TARBALL_PATH_LENGTH,
  );
  const maxPathDepth = boundedInteger(
    "maxPathDepth",
    options.maxPathDepth,
    MAX_NPM_TARBALL_PATH_DEPTH,
  );
  const maxMetaEntryBytes = boundedInteger(
    "maxMetaEntryBytes",
    options.maxMetaEntryBytes,
    MAX_NPM_TARBALL_META_BYTES,
  );
  const maxDecompressionRatio = boundedRatio(options.maxDecompressionRatio);

  const expanded = await decompressBounded(compressed, maxExpandedBytes);
  if (expanded.byteLength / compressed.byteLength > maxDecompressionRatio) {
    throw new Error(
      `The npm tarball decompression ratio exceeds the ${maxDecompressionRatio}:1 safety limit.`,
    );
  }

  const paths = new Map<string, EntryKind>();
  const descendantCounts = new Map<string, number>();
  let entryCount = 0;
  let fileCount = 0;
  let directoryCount = 0;
  let expandedFileBytes = 0;
  let deepestPath = 0;
  let packageName: string | null = null;
  let packageVersion: string | null = null;

  try {
    for await (const entry of entries(expanded, {
      strict: true,
      maxMetaEntrySize: maxMetaEntryBytes,
      platform: "posix",
    })) {
      entryCount += 1;
      if (entryCount > maxEntries) {
        reject(`The npm tarball contains more than ${maxEntries} entries.`);
      }
      if (entry.type !== "File" && entry.type !== "Directory") {
        reject(`The npm tarball contains an unsupported ${entry.type} entry; links and special files are not allowed.`);
      }
      if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
        reject("The npm tarball contains an invalid entry size.");
      }
      if (entry.type === "Directory" && entry.size !== 0) {
        reject("The npm tarball contains a directory entry with file data.");
      }

      const { normalized, depth } = validateEntryPath(
        entry.path,
        entry.type,
        maxPathLength,
        maxPathDepth,
      );
      deepestPath = Math.max(deepestPath, depth);
      const pathKey = normalized.toLowerCase();
      if (paths.has(pathKey)) {
        reject("The npm tarball contains duplicate or case-colliding entry paths.");
      }

      const segments = normalized.split("/");
      for (let index = 1; index < segments.length; index += 1) {
        const ancestor = segments.slice(0, index).join("/");
        if (paths.get(ancestor.toLowerCase()) === "file") {
          reject("The npm tarball contains a file used as a parent directory.");
        }
        descendantCounts.set(
          ancestor.toLowerCase(),
          (descendantCounts.get(ancestor.toLowerCase()) ?? 0) + 1,
        );
      }

      const kind: EntryKind = entry.type === "File" ? "file" : "directory";
      if (kind === "file" && (descendantCounts.get(pathKey) ?? 0) > 0) {
        reject("The npm tarball contains a file that replaces a parent directory.");
      }
      paths.set(pathKey, kind);

      if (kind === "file") {
        fileCount += 1;
        expandedFileBytes += entry.size;
        if (expandedFileBytes > maxExpandedBytes) {
          reject(`The npm tarball contains more than ${maxExpandedBytes} bytes of file data.`);
        }
        if (normalized === "package/package.json") {
          if (entry.size > 100 * 1024) {
            reject("The npm package.json exceeds the 100 KiB identity-metadata limit.");
          }
          let packageMetadata: unknown;
          try {
            packageMetadata = JSON.parse(await entry.text());
          } catch {
            reject("The npm tarball package/package.json is not valid JSON.");
          }
          if (
            typeof packageMetadata !== "object" ||
            packageMetadata === null ||
            Array.isArray(packageMetadata)
          ) {
            reject("The npm tarball package/package.json must contain an object.");
          }
          const metadata = packageMetadata as Record<string, unknown>;
          if (
            typeof metadata.name !== "string" ||
            metadata.name.length === 0 ||
            metadata.name.length > 214 ||
            typeof metadata.version !== "string" ||
            metadata.version.length === 0 ||
            metadata.version.length > 200 ||
            [metadata.name, metadata.version].some((value) =>
              value.split("").some((character) => {
                const code = character.charCodeAt(0);
                return code <= 32 || code === 127;
              })
            )
          ) {
            reject("The npm tarball package/package.json has invalid name or version metadata.");
          }
          packageName = metadata.name;
          packageVersion = metadata.version;
        }
      } else {
        directoryCount += 1;
      }
    }
  } catch (error) {
    if (error instanceof NpmTarballPreflightError) throw error;
    throw new Error("The npm tarball contains a malformed or unsupported tar archive.");
  }

  if (packageName === null || packageVersion === null) {
    throw new Error("The npm tarball does not contain a valid package/package.json identity.");
  }

  return {
    packageName,
    packageVersion,
    sha256: createHash("sha256").update(compressed).digest("hex"),
    compressedBytes: compressed.byteLength,
    expandedBytes: expanded.byteLength,
    expandedFileBytes,
    entryCount,
    fileCount,
    directoryCount,
    maxPathDepth: deepestPath,
  };
}
