import { Buffer } from "node:buffer";
import type { SpritesExecProcess } from "./exec-process-adapter.js";

const API = "https://api.sprites.dev/v1";
const API_VERSION = "2026-12-01";
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_BATCH_BYTES = 64 * 1024 * 1024;
const MAX_READ_BYTES = 64 * 1024 * 1024;

export interface SpritesFilesystemOptions {
  token: string;
  spriteName: string;
  spawn(command: string, signal?: AbortSignal): Promise<SpritesExecProcess>;
  fetch?: typeof globalThis.fetch;
}
export interface SpritesFilesystem {
  readFile(path: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | null>;
  writeFiles(files: readonly { path: string; content: Uint8Array }[], signal?: AbortSignal): Promise<void>;
  removePath(path: string, options?: { force?: boolean; recursive?: boolean; signal?: AbortSignal }): Promise<void>;
}

function validatePath(path: string): void {
  if (typeof path !== "string" || path.length < 2 || path.length > 4096 ||
      !path.startsWith("/") || /[\u0000-\u001f\u007f]/.test(path) ||
      path.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new Error("Sprites filesystem path is invalid.");
  }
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
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}
function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
}
function statusError(status: number): Error {
  if (status === 401 || status === 403) return new Error("Sprites filesystem authorization was rejected.");
  if (status === 404) return new Error("The Sprite or filesystem target was not found.");
  if (status === 413) return new Error("The file exceeds the Sprites write limit.");
  if (status === 429 || status >= 500) return new Error("Sprites filesystem service is temporarily unavailable.");
  return new Error("Sprites rejected the filesystem operation.");
}

/**
 * Sprites 2 only supports fs/write. Reads and removals use the process adapter,
 * preserving raw bytes through base64 and shell-quoting every path.
 */
export function createSpritesFilesystem(options: SpritesFilesystemOptions): SpritesFilesystem {
  const token = options.token.trim();
  if (!token || token.length > 8192 || !/^ed-[0-9a-f]{40}$/.test(options.spriteName)) {
    throw new Error("A valid Sprites filesystem identity and server token are required.");
  }
  const fetcher = options.fetch ?? globalThis.fetch;
  return {
    async readFile(path, signal) {
      validatePath(path);
      const target = quote(path);
      const command = "if [ ! -e " + target + " ]; then exit 44; fi; " +
        "if [ ! -f " + target + " ]; then exit 45; fi; base64 -w0 -- " + target;
      const process = await options.spawn(command, signal);
      const [stdout, _stderr, result] = await Promise.all([
        collect(process.stdout, Math.ceil(MAX_READ_BYTES * 4 / 3) + 16),
        collect(process.stderr, 64 * 1024),
        process.wait(),
      ]);
      if (result.exitCode === 44) return null;
      if (result.exitCode !== 0) {
        throw new Error(result.exitCode === 45 ? "Sprites path is not a regular file." :
          "Unable to read Sprites file (exit " + result.exitCode + ").");
      }
      const encoded = Buffer.from(stdout).toString("ascii");
      if (encoded.length % 4 !== 0 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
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
      for (const file of files) {
        validatePath(file.path);
        if (file.path === "/" || file.path === "/workspace") throw new Error("Sprites root paths cannot be overwritten.");
        if (seen.has(file.path)) throw new Error("Sprites file batch contains a duplicate path.");
        seen.add(file.path);
        if (!(file.content instanceof Uint8Array) || file.content.byteLength > MAX_FILE_BYTES) {
          throw new Error("Sprites file exceeds the write limit.");
        }
        total += file.content.byteLength;
        if (total > MAX_BATCH_BYTES) throw new Error("Sprites file batch exceeds the write limit.");
      }
      for (const file of files) {
        const url = new URL("/sprites/" + encodeURIComponent(options.spriteName) + "/fs/write", API);
        url.searchParams.set("path", file.path);
        url.searchParams.set("mode", "0644");
        url.searchParams.set("mkdirParents", "true");
        let response: Response;
        try {
          const timeout = AbortSignal.timeout(30_000);
          const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
          response = await fetcher(url, {
            method: "PUT",
            headers: {
              authorization: "Bearer " + token,
              "sprites-api-version": API_VERSION,
              "content-type": "application/octet-stream",
            },
            body: Buffer.from(file.content),
            signal: requestSignal,
            redirect: "error",
          });
        } catch (error) {
          if (signal?.aborted) throw signal.reason ?? error;
          throw new Error("Sprites file write outcome is uncertain; inspect the target before retrying.");
        }
        if (!response.ok) { await response.text(); throw statusError(response.status); }
        let receipt: unknown;
        try { receipt = await response.json(); }
        catch { throw new Error("Sprites returned an invalid file-write receipt."); }
        if (typeof receipt !== "object" || receipt === null || !("path" in receipt) ||
            receipt.path !== file.path || !("size" in receipt) || receipt.size !== file.content.byteLength) {
          throw new Error("Sprites file-write receipt did not match the requested path and byte count.");
        }
      }
    },

    async removePath(path, input = {}) {
      validatePath(path);
      if (path === "/" || path === "/workspace") throw new Error("Sprites root paths are protected from deletion.");
      const target = quote(path);
      const command = input.recursive
        ? "rm " + (input.force ? "-rf" : "-r") + " -- " + target
        : "if [ -d " + target + " ] && [ ! -L " + target + " ]; then rmdir -- " + target +
          "; else rm " + (input.force ? "-f" : "") + " -- " + target + "; fi";
      const process = await options.spawn(command, input.signal);
      const [, , result] = await Promise.all([
        collect(process.stdout, 64 * 1024),
        collect(process.stderr, 64 * 1024),
        process.wait(),
      ]);
      if (result.exitCode !== 0) throw new Error("Unable to remove Sprites path (exit " + result.exitCode + ").");
    },
  };
}
