import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { entries } from "tar";

export const MAX_NPM_CLI_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const MAX_NPM_CLI_EXPANDED_BYTES = 100 * 1024 * 1024;
export const MAX_NPM_CLI_ENTRIES = 10_000;
export const MAX_NPM_CLI_PATH_LENGTH = 1_024;
export const MAX_NPM_CLI_PATH_DEPTH = 64;
export const MAX_NPM_CLI_DECOMPRESSION_RATIO = 100;
export const MAX_NPM_CLI_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_NPM_CLI_PACKAGE_JSON_BYTES = 100 * 1024;
export const NPM_CLI_DESTINATION = "/tmp/engineering-director-npm-cli";

function reject(message) {
  throw new Error(message);
}

function validateExactVersion(value) {
  if (typeof value !== "string" || !/^\d+\.\d+\.\d+$/.test(value)) {
    reject("The expected npm CLI version must be an exact major.minor.patch version.");
  }
  return value;
}

function validateSha256(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    reject("The expected npm CLI archive SHA-256 is invalid.");
  }
  return value;
}

function validateNodeEngine(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    value.split("").some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    reject("The expected npm CLI Node engine range is invalid.");
  }
  return value;
}

function validateArchivePath(archivePath, projectRoot, expectedSha256) {
  const absoluteRoot = resolve(projectRoot);
  const absoluteArchive = resolve(archivePath);
  const relativeArchive = relative(absoluteRoot, absoluteArchive).split(sep).join("/");
  if (
    !relativeArchive ||
    relativeArchive.startsWith("../") ||
    relativeArchive === ".." ||
    isAbsolute(relativeArchive) ||
    relativeArchive !== `.engineering-director/artifacts/${expectedSha256}.tgz`
  ) {
    reject("The npm CLI archive path is outside the expected content-addressed artifact location.");
  }
  return absoluteArchive;
}

async function decompressBounded(compressed) {
  let expandedBytes = 0;
  let exceeded = false;
  const input = new ReadableStream({
    start(controller) {
      controller.enqueue(compressed);
      controller.close();
    },
  });
  const bounded = input
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(new TransformStream({
      transform(chunk, controller) {
        expandedBytes += chunk.byteLength;
        if (expandedBytes > MAX_NPM_CLI_EXPANDED_BYTES) {
          exceeded = true;
          throw new Error("expanded-size-limit");
        }
        controller.enqueue(chunk);
      },
    }));

  try {
    return new Uint8Array(await new Response(bounded).arrayBuffer());
  } catch {
    if (exceeded) reject("The npm CLI archive expands beyond the 100 MiB safety limit.");
    reject("The npm CLI archive is not a valid, complete gzip stream.");
  }
}

function validateEntryPath(path, type) {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.length > MAX_NPM_CLI_PATH_LENGTH ||
    path.startsWith("/") ||
    path.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(path)
  ) {
    reject("The npm CLI archive contains an absolute, oversized, or invalid entry path.");
  }
  const normalized = type === "Directory" ? path.replace(/\/+$/, "") : path;
  if (!normalized || (type === "File" && normalized !== path)) {
    reject("The npm CLI archive contains a malformed entry path.");
  }
  const segments = normalized.split("/");
  if (
    segments[0] !== "package" ||
    segments.length > MAX_NPM_CLI_PATH_DEPTH ||
    segments.some((segment) =>
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      segment.includes(":")
    )
  ) {
    reject("The npm CLI archive contains a path outside package/ or a traversal segment.");
  }
  if (segments.length === 1 && type !== "Directory") {
    reject("The npm CLI archive root entry must be a directory.");
  }
  return { normalized, segments };
}

function resolveInside(destination, segments) {
  const target = resolve(destination, ...segments);
  const relativeTarget = relative(destination, target);
  if (
    !relativeTarget ||
    relativeTarget === ".." ||
    relativeTarget.startsWith(`..${sep}`) ||
    isAbsolute(relativeTarget)
  ) {
    reject("The npm CLI archive entry escaped its dedicated extraction directory.");
  }
  return target;
}

async function ensureDirectoryPath(destination, targetDirectory) {
  const relativeDirectory = relative(destination, targetDirectory);
  const segments = relativeDirectory ? relativeDirectory.split(sep) : [];
  let current = destination;
  for (const segment of segments) {
    current = resolve(current, segment);
    try {
      await mkdir(current, { mode: 0o700 });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const metadata = await lstat(current);
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
        reject("The npm CLI extraction path contains a non-directory or symbolic-link parent.");
      }
    }
  }
}

async function parsePackageMetadata(packageJsonPath, expectedVersion, expectedNodeEngine) {
  const metadata = await lstat(packageJsonPath);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > MAX_NPM_CLI_PACKAGE_JSON_BYTES) {
    reject("The extracted npm CLI package.json is missing, unsafe, or oversized.");
  }
  let packageJson;
  try {
    packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  } catch {
    reject("The extracted npm CLI package.json is not valid JSON.");
  }
  if (
    typeof packageJson !== "object" ||
    packageJson === null ||
    Array.isArray(packageJson) ||
    packageJson.name !== "npm" ||
    packageJson.version !== expectedVersion ||
    typeof packageJson.engines?.node !== "string" ||
    packageJson.engines.node !== expectedNodeEngine ||
    typeof packageJson.bin !== "object" ||
    packageJson.bin === null ||
    packageJson.bin.npm !== "bin/npm-cli.js"
  ) {
    reject("The extracted npm CLI package identity, Node engine, or npm entrypoint does not match verified registry metadata.");
  }
  const cliPath = resolve(dirname(packageJsonPath), packageJson.bin.npm);
  const cliMetadata = await lstat(cliPath).catch(() => null);
  if (!cliMetadata?.isFile() || cliMetadata.isSymbolicLink()) {
    reject("The verified npm CLI entrypoint is missing or is not a regular file.");
  }
  return {
    name: "npm",
    version: expectedVersion,
    nodeEngine: expectedNodeEngine,
    cliPath,
  };
}

/**
 * Extracts only regular files and directories from a verified npm CLI tarball.
 * It uses the pinned tar entries parser but never calls tar.extract()/tar.x().
 * All paths are revalidated and every file is created exclusively beneath a
 * fresh dedicated directory; archive links and special files are rejected.
 */
export async function extractVerifiedNpmCliArchive(input) {
  const expectedSha256 = validateSha256(input.expectedSha256);
  const expectedVersion = validateExactVersion(input.expectedVersion);
  const expectedNodeEngine = validateNodeEngine(input.expectedNodeEngine);
  const projectRoot = resolve(input.projectRoot ?? "/vercel/sandbox/project");
  const destination = resolve(input.destinationPath ?? NPM_CLI_DESTINATION);
  if (destination === projectRoot || destination.startsWith(`${projectRoot}${sep}`)) {
    reject("The npm CLI extraction directory must be outside the project workspace.");
  }

  const archivePath = validateArchivePath(input.archivePath, projectRoot, expectedSha256);
  const archiveMetadata = await lstat(archivePath);
  if (!archiveMetadata.isFile() || archiveMetadata.isSymbolicLink()) {
    reject("The content-addressed npm CLI archive is missing or is not a regular file.");
  }
  if (archiveMetadata.size <= 0 || archiveMetadata.size > MAX_NPM_CLI_ARCHIVE_BYTES) {
    reject("The npm CLI archive is empty or exceeds the 50 MiB compressed limit.");
  }

  const compressed = await readFile(archivePath);
  const actualSha256 = createHash("sha256").update(compressed).digest("hex");
  if (actualSha256 !== expectedSha256) {
    reject("The npm CLI archive bytes do not match the approved SHA-256 digest.");
  }
  if (compressed[0] !== 0x1f || compressed[1] !== 0x8b) {
    reject("The npm CLI artifact is not a gzip-compressed tarball.");
  }

  const expanded = await decompressBounded(compressed);
  if (expanded.byteLength / compressed.byteLength > MAX_NPM_CLI_DECOMPRESSION_RATIO) {
    reject("The npm CLI archive exceeds the 100:1 decompression-ratio limit.");
  }

  await mkdir(destination, { mode: 0o700 });
  const paths = new Map();
  const descendantCounts = new Map();
  let entryCount = 0;
  let fileCount = 0;
  let directoryCount = 0;
  let maxPathDepth = 0;
  let expandedFileBytes = 0;
  let packageJsonPath = null;
  let cliEntrypointSeen = false;

  try {
    for await (const entry of entries(expanded, {
      strict: true,
      maxMetaEntrySize: 64 * 1024,
      platform: "posix",
    })) {
      entryCount += 1;
      if (entryCount > MAX_NPM_CLI_ENTRIES) {
        reject("The npm CLI archive contains more than 10,000 entries.");
      }
      if (entry.type !== "File" && entry.type !== "Directory") {
        reject("The npm CLI archive contains a link or special file; only regular files and directories are allowed.");
      }
      if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
        reject("The npm CLI archive contains an invalid entry size.");
      }
      if (entry.type === "Directory" && entry.size !== 0) {
        reject("The npm CLI archive contains a directory entry with file data.");
      }
      if (entry.type === "File" && entry.size > MAX_NPM_CLI_FILE_BYTES) {
        reject("The npm CLI archive contains a file larger than the 10 MiB per-file limit.");
      }

      const { normalized, segments } = validateEntryPath(entry.path, entry.type);
      maxPathDepth = Math.max(maxPathDepth, segments.length);
      const pathKey = normalized.toLowerCase();
      if (paths.has(pathKey)) {
        reject("The npm CLI archive contains duplicate or case-colliding paths.");
      }

      for (let index = 1; index < segments.length; index += 1) {
        const ancestor = segments.slice(0, index).join("/");
        const ancestorKey = ancestor.toLowerCase();
        if (paths.get(ancestorKey) === "file") {
          reject("The npm CLI archive contains a file used as a parent directory.");
        }
        descendantCounts.set(ancestorKey, (descendantCounts.get(ancestorKey) ?? 0) + 1);
      }

      const kind = entry.type === "File" ? "file" : "directory";
      if (kind === "file" && (descendantCounts.get(pathKey) ?? 0) > 0) {
        reject("The npm CLI archive contains a file that replaces a parent directory.");
      }
      paths.set(pathKey, kind);

      if (normalized === "package/package.json") {
        packageJsonPath = resolveInside(destination, segments.slice(1));
      }
      if (normalized === "package/bin/npm-cli.js") {
        cliEntrypointSeen = true;
      }

      if (kind === "directory") {
        directoryCount += 1;
        if (segments.length > 1) {
          const directoryPath = resolveInside(destination, segments.slice(1));
          await ensureDirectoryPath(destination, directoryPath);
        }
        continue;
      }

      fileCount += 1;
      expandedFileBytes += entry.size;
      if (expandedFileBytes > MAX_NPM_CLI_EXPANDED_BYTES) {
        reject("The npm CLI archive contains more than 100 MiB of file data.");
      }
      const bytes = new Uint8Array(await entry.arrayBuffer());
      if (bytes.byteLength !== entry.size) {
        reject("An npm CLI archive entry's extracted byte count does not match its header.");
      }
      const target = resolveInside(destination, segments.slice(1));
      await ensureDirectoryPath(destination, dirname(target));
      if (normalized === "package/package.json" && bytes.byteLength > MAX_NPM_CLI_PACKAGE_JSON_BYTES) {
        reject("The npm CLI package.json exceeds the 100 KiB metadata limit.");
      }
      await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
    }

    if (!packageJsonPath || !cliEntrypointSeen) {
      reject("The npm CLI archive is missing package/package.json or bin/npm-cli.js.");
    }
    const packageIdentity = await parsePackageMetadata(
      packageJsonPath,
      expectedVersion,
      expectedNodeEngine,
    );
    return {
      ...packageIdentity,
      archiveSha256: actualSha256,
      compressedBytes: compressed.byteLength,
      expandedBytes: expanded.byteLength,
      expandedFileBytes,
      entryCount,
      fileCount,
      directoryCount,
      maxPathDepth,
    };
  } catch (error) {
    await rm(destination, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
