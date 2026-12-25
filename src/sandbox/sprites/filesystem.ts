import { Buffer } from "node:buffer";
import { posix } from "node:path";
import type { SpritesExecProcess } from "./exec-process-adapter.js";

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_BATCH_BYTES = 64 * 1024 * 1024;
const MAX_READ_BYTES = 64 * 1024 * 1024;
const TRANSFER_CHUNK_BYTES = 64 * 1024;

export interface SpritesFilesystemOptions {
  workspaceRoot: string;
  spawn(
    command: string,
    options?: { stdin?: boolean; signal?: AbortSignal },
  ): Promise<SpritesExecProcess>;
}
export interface SpritesFilesystem {
  readFile(path: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | null>;
  writeFiles(files: readonly { path: string; content: Uint8Array }[], signal?: AbortSignal): Promise<void>;
  removePath(path: string, options?: { force?: boolean; recursive?: boolean; signal?: AbortSignal }): Promise<void>;
}

function normalizeWorkspaceRoot(root: string): string {
  if (
    typeof root !== "string" ||
    !root.startsWith("/") ||
    root.length > 4096 ||
    /[\u0000-\u001f\u007f]/.test(root) ||
    root.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw new Error("Sprites workspace root is invalid.");
  }
  const normalized = posix.resolve(root);
  if (normalized === "/") throw new Error("Sprites workspace root cannot be the filesystem root.");
  return normalized;
}

function validatePath(path: string, workspaceRoot: string): string {
  if (
    typeof path !== "string" ||
    path.length < 2 ||
    path.length > 4096 ||
    !path.startsWith("/") ||
    /[\u0000-\u001f\u007f]/.test(path) ||
    path.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw new Error("Sprites filesystem path is invalid.");
  }
  const normalized = posix.resolve(path);
  if (normalized === workspaceRoot || !normalized.startsWith(workspaceRoot + "/")) {
    throw new Error("Sprites filesystem path must stay inside the workspace.");
  }
  return normalized;
}

function quote(path: string): string {
  return "'" + path.replace(/'/g, "'\\''") + "'";
}

async function collect(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("Sprites filesystem output exceeded its size limit.");
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function readCommand(workspaceRoot: string, path: string): string {
  return [
    "root=$(realpath -e -- " + quote(workspaceRoot) + ") || exit 64",
    "target=$(realpath -e -- " + quote(path) + ") || exit 44",
    'case "$target" in "$root"/*) ;; *) exit 46;; esac',
    '[ -f "$target" ] || exit 45',
    'base64 -w0 -- "$target"',
  ].join("; ");
}

function writeCommand(): string {
  return [
    "IFS= read -r root || exit 64",
    "IFS= read -r path || exit 64",
    "IFS= read -r size || exit 64",
    'case "$size" in ""|*[!0-9]*) exit 64;; esac',
    'root_real=$(realpath -e -- "$root") || exit 64',
    'parent=$(dirname -- "$path")',
    'candidate="$parent"',
    'while [ ! -e "$candidate" ]; do next=$(dirname -- "$candidate"); [ "$next" != "$candidate" ] || exit 64; candidate="$next"; done',
    'candidate_real=$(realpath -e -- "$candidate") || exit 64',
    'case "$candidate_real" in "$root_real"|"$root_real"/*) ;; *) exit 46;; esac',
    'mkdir -p -- "$parent" || exit 64',
    'parent_real=$(realpath -e -- "$parent") || exit 64',
    'case "$parent_real" in "$root_real"|"$root_real"/*) ;; *) exit 46;; esac',
    'target="$parent_real/$(basename -- "$path")"',
    '[ ! -L "$target" ] || exit 46',
    '[ ! -d "$target" ] || exit 45',
    'tmp=$(mktemp "$parent_real/.ed-write.XXXXXX") || exit 64',
    'trap \'rm -f -- "$tmp"\' EXIT',
    'umask 077',
    'head -c "$size" > "$tmp" || exit 64',
    'actual=$(wc -c < "$tmp") || exit 64',
    '[ "$actual" = "$size" ] || exit 65',
    'parent_after=$(realpath -e -- "$parent") || exit 64',
    '[ "$parent_after" = "$parent_real" ] || exit 46',
    '[ ! -L "$target" ] || exit 46',
    'chmod 0600 -- "$tmp" || exit 64',
    'mv -f -- "$tmp" "$target" || exit 64',
    'trap - EXIT',
  ].join("; ");
}

function removeCommand(workspaceRoot: string, path: string, input: { force?: boolean; recursive?: boolean }): string {
  const parent = posix.dirname(path);
  const basename = quote(posix.basename(path));
  const deletion = input.recursive
    ? "rm " + (input.force ? "-rf" : "-r") + " -- \"$target\""
    : "if [ -d \"$target\" ] && [ ! -L \"$target\" ]; then rmdir -- \"$target\"; else rm " +
      (input.force ? "-f" : "") + " -- \"$target\"; fi";
  return [
    "root=$(realpath -e -- " + quote(workspaceRoot) + ") || exit 64",
    "parent=$(realpath -m -- " + quote(parent) + ") || exit 64",
    'case "$parent" in "$root"|"$root"/*) ;; *) exit 46;; esac',
    'target="$parent"/' + basename,
    deletion,
  ].join("; ");
}

/**
 * Sprites 2's HTTP fs/write endpoint creates root-owned files. Writes therefore
 * go through the exec stdin stream so files belong to the sandbox user. Reads
 * use base64 over stdout; removals use shell commands. All paths are constrained
 * to workspaceRoot, with realpath checks to reject symlink escapes.
 */
export function createSpritesFilesystem(options: SpritesFilesystemOptions): SpritesFilesystem {
  const workspaceRoot = normalizeWorkspaceRoot(options.workspaceRoot);
  return {
    async readFile(path, signal) {
      const target = validatePath(path, workspaceRoot);
      const process = await options.spawn(
        readCommand(workspaceRoot, target),
        signal ? { signal } : undefined,
      );
      const [stdout, , result] = await Promise.all([
        collect(process.stdout, Math.ceil(MAX_READ_BYTES * 4 / 3) + 16),
        collect(process.stderr, 64 * 1024),
        process.wait(),
      ]);
      if (result.exitCode === 44) return null;
      if (result.exitCode === 45) throw new Error("Sprites path is not a regular file.");
      if (result.exitCode === 46) throw new Error("Sprites file resolves outside the workspace.");
      if (result.exitCode !== 0) {
        throw new Error("Unable to read Sprites file (exit " + result.exitCode + ").");
      }
      const encoded = Buffer.from(stdout).toString("ascii");
      if (
        encoded.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)
      ) {
        throw new Error("Sprites returned invalid base64 file content.");
      }
      const bytes = Buffer.from(encoded, "base64");
      if (bytes.byteLength > MAX_READ_BYTES) throw new Error("Sprites file exceeds the read limit.");
      return bytesStream(new Uint8Array(bytes));
    },

    async writeFiles(files, signal) {
      if (files.length > 512) throw new Error("Sprites file batch contains too many files.");
      const seen = new Set<string>();
      let total = 0;
      const validated = files.map((file) => {
        const path = validatePath(file.path, workspaceRoot);
        if (path.endsWith("/")) throw new Error("Sprites file path must name a file.");
        if (seen.has(path)) throw new Error("Sprites file batch contains a duplicate path.");
        seen.add(path);
        if (!(file.content instanceof Uint8Array) || file.content.byteLength > MAX_FILE_BYTES) {
          throw new Error("Sprites file exceeds the write limit.");
        }
        total += file.content.byteLength;
        if (total > MAX_BATCH_BYTES) throw new Error("Sprites file batch exceeds the write limit.");
        return { path, content: file.content };
      });

      for (const file of validated) {
        const process = await options.spawn(writeCommand(), { stdin: true, signal });
        if (!process.stdin) {
          await process.kill();
          throw new Error("Sprites exec provider did not expose stdin for file transfer.");
        }
        const stdoutPromise = collect(process.stdout, 64 * 1024);
        const stderrPromise = collect(process.stderr, 64 * 1024);
        const waitPromise = process.wait();
        const writer = process.stdin.getWriter();
        try {
          const header = new TextEncoder().encode(
            workspaceRoot + "\n" + file.path + "\n" + String(file.content.byteLength) + "\n",
          );
          await writer.write(header);
          for (let offset = 0; offset < file.content.byteLength; offset += TRANSFER_CHUNK_BYTES) {
            await writer.write(file.content.subarray(
              offset,
              Math.min(offset + TRANSFER_CHUNK_BYTES, file.content.byteLength),
            ));
          }
          await writer.close();
        } catch (error) {
          await writer.abort(error).catch(() => undefined);
          await process.kill().catch(() => undefined);
          throw error;
        } finally {
          writer.releaseLock();
        }
        const [, , result] = await Promise.all([stdoutPromise, stderrPromise, waitPromise]);
        if (result.exitCode !== 0) {
          throw new Error("Unable to write Sprites file (exit " + result.exitCode + ").");
        }
      }
    },

    async removePath(path, input = {}) {
      const target = validatePath(path, workspaceRoot);
      const process = await options.spawn(
        removeCommand(workspaceRoot, target, input),
        input.signal ? { signal: input.signal } : undefined,
      );
      const [, , result] = await Promise.all([
        collect(process.stdout, 64 * 1024),
        collect(process.stderr, 64 * 1024),
        process.wait(),
      ]);
      if (result.exitCode !== 0) {
        throw new Error("Unable to remove Sprites path (exit " + result.exitCode + ").");
      }
    },
  };
}
