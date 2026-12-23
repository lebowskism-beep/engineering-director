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
  input?: { chunks: Uint8Array[] },
): SpritesExecProcess {
  const stdin = input
    ? new WritableStream<Uint8Array>({
        write(chunk) { input.chunks.push(new Uint8Array(chunk)); },
      })
    : undefined;
  return {
    ...(stdin ? { stdin } : {}),
    stdout: stream(stdout),
    stderr: stream(new Uint8Array()),
    wait: vi.fn(async () => ({ exitCode })),
    kill: vi.fn(async () => undefined),
  };
}

describe("Sprites 2 filesystem adapter", () => {
  it("writes binary files through exec stdin as the sandbox user", async () => {
    const bytes = Uint8Array.of(0, 255, 1, 65, 0);
    const chunks: Uint8Array[] = [];
    const process = processResult(new Uint8Array(), 0, { chunks });
    const spawn = vi.fn(async () => process);
    const fs = createSpritesFilesystem({ workspaceRoot: "/workspace", spawn });

    await fs.writeFiles([{ path: "/workspace/src/data.bin", content: bytes }]);

    expect(spawn).toHaveBeenCalledWith(
      expect.stringContaining("head -c"),
      { stdin: true, signal: undefined },
    );
    expect(spawn.mock.calls[0]?.[0]).toContain("realpath -e");
    expect(spawn.mock.calls[0]?.[0]).toContain("mktemp");
    expect(spawn.mock.calls[0]?.[0]).toContain("mv -f");
    const transfer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
    const first = transfer.indexOf(10);
    const second = transfer.indexOf(10, first + 1);
    const third = transfer.indexOf(10, second + 1);
    expect(transfer.subarray(0, first).toString("utf8")).toBe("/workspace");
    expect(transfer.subarray(first + 1, second).toString("utf8")).toBe("/workspace/src/data.bin");
    expect(transfer.subarray(second + 1, third).toString("utf8")).toBe(String(bytes.byteLength));
    expect(transfer.subarray(third + 1)).toEqual(Buffer.from(bytes));
    expect(process.stdin).toBeDefined();
  });

  it("reads arbitrary binary bytes without UTF-8 conversion and verifies workspace containment", async () => {
    const bytes = Uint8Array.of(0, 255, 65, 195, 40);
    const encoded = new TextEncoder().encode(Buffer.from(bytes).toString("base64"));
    const spawn = vi.fn(async () => processResult(encoded));
    const fs = createSpritesFilesystem({ workspaceRoot: "/workspace", spawn });
    const result = await fs.readFile("/workspace/src/image.bin");
    const reader = result!.getReader();
    expect((await reader.read()).value).toEqual(bytes);
    await expect(reader.read()).resolves.toMatchObject({ done: true });
    expect(spawn.mock.calls[0]?.[0]).toContain("realpath -e");
    expect(spawn.mock.calls[0]?.[0]).toContain("case \"$target\" in \"$root\"/*)");
    expect(spawn.mock.calls[0]?.[0]).toContain("base64 -w0");
  });

  it("returns null only when missing, and rejects directories or symlink escapes", async () => {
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
    const escaped = createSpritesFilesystem({
      workspaceRoot: "/workspace",
      spawn: vi.fn(async () => processResult(new Uint8Array(), 46)),
    });
    await expect(escaped.readFile("/workspace/link-to-etc")).rejects.toThrow("outside the workspace");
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
    expect(commands[0]).toContain("'/workspace/it'\\''s a file'");
    expect(commands[0]).toContain("realpath -m");
    expect(commands[0]).toContain("rmdir --");
    expect(commands[0]).not.toContain("rm -rf");
    expect(commands[1]).toContain("rm -r -- '/workspace/old-folder'");
    expect(commands[2]).toContain("rm -rf -- '/workspace/force-folder'");
  });

  it("rejects workspace escapes, protected roots, duplicate paths, and oversized writes before side effects", async () => {
    const spawn = vi.fn(async () => processResult(new Uint8Array()));
    const fs = createSpritesFilesystem({ workspaceRoot: "/workspace", spawn });
    await expect(fs.removePath("/workspace")).rejects.toThrow("workspace");
    await expect(fs.removePath("/workspace/../etc")).rejects.toThrow("invalid");
    await expect(fs.writeFiles([{ path: "/workspace2/passwd", content: new Uint8Array() }]))
      .rejects.toThrow("inside the workspace");
    await expect(fs.writeFiles([{ path: "/workspace/../etc/passwd", content: new Uint8Array() }]))
      .rejects.toThrow("invalid");
    await expect(fs.writeFiles([
      { path: "/workspace/a", content: new Uint8Array() },
      { path: "/workspace/a", content: new Uint8Array() },
    ])).rejects.toThrow("duplicate");
    await expect(fs.writeFiles([
      { path: "/workspace/large", content: new Uint8Array(16 * 1024 * 1024 + 1) },
    ])).rejects.toThrow("write limit");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("requires stdin and kills a process that cannot accept file bytes", async () => {
    const process = processResult(new Uint8Array());
    const spawn = vi.fn(async () => process);
    const fs = createSpritesFilesystem({ workspaceRoot: "/workspace", spawn });
    await expect(fs.writeFiles([
      { path: "/workspace/no-stdin", content: Uint8Array.of(1, 2, 3) },
    ])).rejects.toThrow("did not expose stdin");
    expect(process.kill).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid workspace root", () => {
    expect(() => createSpritesFilesystem({
      workspaceRoot: "/",
      spawn: vi.fn(),
    })).toThrow("filesystem root");
  });
});
