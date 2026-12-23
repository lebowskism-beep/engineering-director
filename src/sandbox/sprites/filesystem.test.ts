import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import type { SpritesExecProcess } from "./exec-process-adapter.js";
import { createSpritesFilesystem } from "./filesystem.js";

function stream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
}
function processResult(stdout: Uint8Array, exitCode = 0): SpritesExecProcess {
  return {
    stdout: stream(stdout),
    stderr: stream(new Uint8Array()),
    wait: vi.fn(async () => ({ exitCode })),
    kill: vi.fn(async () => undefined),
  };
}
const spriteName = "ed-" + "a".repeat(40);

describe("Sprites 2 filesystem adapter", () => {
  it("writes raw bytes through the versioned fs/write API and verifies the receipt", async () => {
    const bytes = Uint8Array.of(0, 255, 1, 65);
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ path: "/workspace/data.bin", size: bytes.byteLength }), { status: 200 }));
    const spawn = vi.fn(async () => processResult(new Uint8Array()));
    const fs = createSpritesFilesystem({ token: "server-secret", spriteName, fetch: fetcher, spawn });
    await fs.writeFiles([{ path: "/workspace/data.bin", content: bytes }]);
    const [url, init] = fetcher.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe("/v1/sprites/" + spriteName + "/fs/write");
    expect(parsed.searchParams.get("path")).toBe("/workspace/data.bin");
    expect(parsed.searchParams.get("mkdirParents")).toBe("true");
    expect(init?.method).toBe("PUT");
    expect(init?.headers).toMatchObject({
      authorization: "Bearer server-secret",
      "sprites-api-version": "2026-12-01",
      "content-type": "application/octet-stream",
    });
    expect(Buffer.from(init?.body as Uint8Array)).toEqual(Buffer.from(bytes));
    expect(spawn).not.toHaveBeenCalled();
  });

  it("reads arbitrary binary bytes without UTF-8 conversion", async () => {
    const bytes = Uint8Array.of(0, 255, 65, 195, 40);
    const encoded = new TextEncoder().encode(Buffer.from(bytes).toString("base64"));
    const spawn = vi.fn(async () => processResult(encoded));
    const fs = createSpritesFilesystem({ token: "token", spriteName, spawn });
    const result = await fs.readFile("/workspace/image.bin");
    const reader = result!.getReader();
    expect((await reader.read()).value).toEqual(bytes);
    await expect(reader.read()).resolves.toMatchObject({ done: true });
    expect(spawn).toHaveBeenCalledWith(
      "if [ ! -e '/workspace/image.bin' ]; then exit 44; fi; if [ ! -f '/workspace/image.bin' ]; then exit 45; fi; base64 -w0 -- '/workspace/image.bin'",
      undefined,
    );
  });

  it("returns null only when the path is missing and rejects directories", async () => {
    const missing = createSpritesFilesystem({
      token: "token", spriteName,
      spawn: vi.fn(async () => processResult(new Uint8Array(), 44)),
    });
    await expect(missing.readFile("/workspace/missing")).resolves.toBeNull();
    const directory = createSpritesFilesystem({
      token: "token", spriteName,
      spawn: vi.fn(async () => processResult(new Uint8Array(), 45)),
    });
    await expect(directory.readFile("/workspace/folder")).rejects.toThrow("not a regular file");
  });

  it("shell-quotes paths and only recursively removes on explicit request", async () => {
    const commands: string[] = [];
    const spawn = vi.fn(async (command: string) => {
      commands.push(command);
      return processResult(new Uint8Array());
    });
    const fs = createSpritesFilesystem({ token: "token", spriteName, spawn });
    await fs.removePath("/workspace/it's a file");
    await fs.removePath("/workspace/old-folder", { recursive: true });
    await fs.removePath("/workspace/force-folder", { recursive: true, force: true });
    expect(commands[0]).toContain("'/workspace/it'\\''s a file'");
    expect(commands[0]).toContain("rmdir --");
    expect(commands[0]).not.toContain("rm -rf");
    expect(commands[1]).toBe("rm -r -- '/workspace/old-folder'");
    expect(commands[2]).toBe("rm -rf -- '/workspace/force-folder'");
  });

  it("rejects protected roots, duplicate paths, and oversized writes before side effects", async () => {
    const fetcher = vi.fn();
    const spawn = vi.fn(async () => processResult(new Uint8Array()));
    const fs = createSpritesFilesystem({ token: "token", spriteName, fetch: fetcher, spawn });
    await expect(fs.removePath("/workspace")).rejects.toThrow("protected");
    await expect(fs.removePath("/workspace/../etc")).rejects.toThrow("invalid");
    await expect(fs.writeFiles([{ path: "/workspace/../etc/passwd", content: new Uint8Array() }]))
      .rejects.toThrow("invalid");
    await expect(fs.writeFiles([
      { path: "/workspace/a", content: new Uint8Array() },
      { path: "/workspace/a", content: new Uint8Array() },
    ])).rejects.toThrow("duplicate");
    await expect(fs.writeFiles([
      { path: "/workspace/large", content: new Uint8Array(16 * 1024 * 1024 + 1) },
    ])).rejects.toThrow("write limit");
    expect(fetcher).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("does not retry an uncertain write after a transport failure", async () => {
    const fetcher = vi.fn(async () => { throw new Error("connection dropped"); });
    const fs = createSpritesFilesystem({
      token: "token", spriteName, fetch: fetcher,
      spawn: vi.fn(async () => processResult(new Uint8Array())),
    });
    await expect(fs.writeFiles([
      { path: "/workspace/uncertain", content: Uint8Array.of(1, 2, 3) },
    ])).rejects.toThrow("outcome is uncertain");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
