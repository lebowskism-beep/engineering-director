import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import type { SpritesExecProcess } from "./exec-process-adapter.js";
import { createSpritesFilesystem } from "./filesystem.js";

function stream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
}
function processResult(
  stdout: Uint8Array,
  exitCode = 0,
  captureInput?: Uint8Array[],
): SpritesExecProcess {
  const stdin = captureInput
    ? new WritableStream<Uint8Array>({
        write(chunk) { captureInput.push(chunk.slice()); },
      })
    : undefined;
  return {
    stdout: stream(stdout),
    stderr: stream(new Uint8Array()),
    ...(stdin ? { stdin } : {}),
    wait: vi.fn(async () => ({ exitCode })),
    kill: vi.fn(async () => undefined),
  };
}
function join(chunks: Uint8Array[]): Uint8Array {
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

describe("Sprites 2 filesystem adapter", () => {
  it("writes binary bytes over bounded stdin and creates files as the sandbox user", async () => {
    const bytes = Uint8Array.of(0, 255, 1, 65);
    const chunks: Uint8Array[] = [];
    const spawn = vi.fn(async (_command: string, _options?: { stdin?: boolean; signal?: AbortSignal }) =>
      processResult(new Uint8Array(), 0, chunks));
    const fs = createSpritesFilesystem({ workspaceRoot: "/workspace", spawn });

    await fs.writeFiles([{ path: "/workspace/data.bin", content: bytes }]);

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[0]).toContain("head -c");
    expect(spawn.mock.calls[0]?.[0]).toContain("wc -c");
    expect(spawn.mock.calls[0]?.[0]).toContain("mktemp");
    expect(spawn.mock.calls[0]?.[0]).toContain("chmod 0600");
    expect(spawn.mock.calls[0]?.[0]).not.toContain("/workspace/data.bin");
    expect(spawn.mock.calls[0]?.[1]).toEqual({ stdin: true, signal: undefined });
    const expectedHeader = new TextEncoder().encode("/workspace\n/workspace/data.bin\n4\n");
    const captured = join(chunks);
    expect(captured.subarray(0, expectedHeader.byteLength)).toEqual(expectedHeader);
    expect(captured.subarray(expectedHeader.byteLength)).toEqual(bytes);
  });

  it("reads arbitrary binary bytes without UTF-8 conversion and constrains real paths", async () => {
    const bytes = Uint8Array.of(0, 255, 65, 195, 40);
    const encoded = new TextEncoder().encode(Buffer.from(bytes).toString("base64"));
    const spawn = vi.fn(async (_command: string, _options?: { stdin?: boolean; signal?: AbortSignal }) =>
      processResult(encoded));
    const fs = createSpritesFilesystem({ workspaceRoot: "/workspace", spawn });

    const result = await fs.readFile("/workspace/image.bin");
    const reader = result!.getReader();
    expect((await reader.read()).value).toEqual(bytes);
    await expect(reader.read()).resolves.toMatchObject({ done: true });
    expect(spawn.mock.calls[0]?.[0]).toContain("realpath -e -- '/workspace/image.bin'");
    expect(spawn.mock.calls[0]?.[0]).toContain('case "$target" in "$root"/*)');
    expect(spawn.mock.calls[0]?.[1]).toBeUndefined();
  });

  it("returns null for missing files and rejects directories or symlink escapes", async () => {
    const missing = createSpritesFilesystem({
      workspaceRoot: "/workspace",
      spawn: vi.fn(async () => processResult(new Uint8Array(), 44)),
    });
    await expect(missing.readFile("/workspace/missing")).resolves.toBeNull();

    const directory = createSpritesFilesystem({
      workspaceRoot: "/workspace",
      spawn: vi.fn(async () => processResult(new Uint8Array(), 45)),
    });
    await expect(directory.readFile("/workspace/folder")).rejects.toThrow("not a regular file");

    const escape = createSpritesFilesystem({
      workspaceRoot: "/workspace",
      spawn: vi.fn(async () => processResult(new Uint8Array(), 46)),
    });
    await expect(escape.readFile("/workspace/link")).rejects.toThrow("outside the workspace");
  });

  it("shell-quotes paths and only recursively removes on explicit request", async () => {
    const commands: string[] = [];
    const spawn = vi.fn(async (command: string) => {
      commands.push(command);
      return processResult(new Uint8Array());
    });
    const fs = createSpritesFilesystem({ workspaceRoot: "/workspace", spawn });

    await fs.removePath("/workspace/it's a file");
    await fs.removePath("/workspace/old-folder", { recursive: true });
    await fs.removePath("/workspace/force-folder", { recursive: true, force: true });

    expect(commands[0]).toContain("'it'\\''s a file'");
    expect(commands[0]).toContain('target="$parent"/');
    expect(commands[0]).toContain('rmdir -- "$target"');
    expect(commands[0]).not.toContain("rm -rf");
    expect(commands[1]).toContain('rm -r -- "$target"');
    expect(commands[2]).toContain('rm -rf -- "$target"');
  });

  it("rejects path traversal, paths outside the workspace, duplicate paths, and oversized writes", async () => {
    const spawn = vi.fn(async () => processResult(new Uint8Array()));
    const fs = createSpritesFilesystem({ workspaceRoot: "/workspace", spawn });

    await expect(fs.removePath("/workspace")).rejects.toThrow("inside the workspace");
    await expect(fs.removePath("/workspace/../etc")).rejects.toThrow("invalid");
    await expect(fs.removePath("/etc/passwd")).rejects.toThrow("inside the workspace");
    await expect(fs.writeFiles([{ path: "/workspace/../etc/passwd", content: new Uint8Array() }]))
      .rejects.toThrow("invalid");
    await expect(fs.writeFiles([{ path: "/tmp/outside", content: new Uint8Array() }]))
      .rejects.toThrow("inside the workspace");
    await expect(fs.writeFiles([
      { path: "/workspace/a", content: new Uint8Array() },
      { path: "/workspace/a", content: new Uint8Array() },
    ])).rejects.toThrow("duplicate");
    await expect(fs.writeFiles([
      { path: "/workspace/large", content: new Uint8Array(16 * 1024 * 1024 + 1) },
    ])).rejects.toThrow("write limit");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("rejects file transfer when the provider omits stdin", async () => {
    const process = processResult(new Uint8Array());
    const kill = vi.spyOn(process, "kill");
    const fs = createSpritesFilesystem({
      workspaceRoot: "/workspace",
      spawn: vi.fn(async () => process),
    });
    await expect(fs.writeFiles([
      { path: "/workspace/no-stdin", content: Uint8Array.of(1) },
    ])).rejects.toThrow("did not expose stdin");
    expect(kill).toHaveBeenCalledTimes(1);
  });
});
