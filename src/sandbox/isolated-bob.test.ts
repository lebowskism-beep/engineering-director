import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  BOB_BINARY_SHA256,
  BOB_SANDBOX_TIMEOUT_MS,
  MAX_BOB_ARTIFACT_BYTES,
  runBobModelInIsolatedSandbox,
  runBobSpecInIsolatedSandbox,
  type BobSandbox,
} from "./isolated-bob.js";

function glbFixture(): Buffer {
  const json = Buffer.from(JSON.stringify({
    asset: { version: "2.0" },
    meshes: [{ primitives: [] }],
    nodes: [{ mesh: 0 }],
    buffers: [{ byteLength: 4 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  }));
  const padding = (4 - (json.length % 4)) % 4;
  const padded = Buffer.concat([json, Buffer.alloc(padding, 0x20)]);
  const binary = Buffer.from([0, 0, 0, 0]);
  const binaryHeader = Buffer.alloc(8);
  binaryHeader.writeUInt32LE(binary.length, 0);
  binaryHeader.writeUInt32LE(0x004e4942, 4);
  const header = Buffer.alloc(20);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + padded.length + binaryHeader.length + binary.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, padded, binaryHeader, binary]);
}

function pngFixture(): Buffer {
  const bytes = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(400, 16);
  bytes.writeUInt32BE(300, 20);
  return bytes;
}

function sandboxFixture(options?: {
  parts?: Record<string, { watertight: boolean; faces: number }>;
  glb?: Buffer;
  png?: Buffer;
}): BobSandbox {
  const glb = options?.glb ?? glbFixture();
  const png = options?.png ?? pngFixture();
  let commandIndex = 0;
  return {
    writeFiles: vi.fn(async () => undefined),
    runCommand: vi.fn(async () => {
      const index = commandIndex++;
      const outputs = [
        { exitCode: 0, stdout: async () => "", stderr: async () => "" },
        { exitCode: 0, stdout: async () => "bob 1.3.3\n", stderr: async () => "" },
        {
          exitCode: 0,
          stdout: async () => JSON.stringify({
            ok: true,
            elapsed_ms: 12,
            parts: options?.parts ?? { body: { watertight: true, faces: 120 } },
            warnings: [],
          }) + "\nOK",
          stderr: async () => "",
        },
        { exitCode: 0, stdout: async () => "wrote preview.png", stderr: async () => "" },
        { exitCode: 0, stdout: async () => `${glb.byteLength}\n${png.byteLength}\n`, stderr: async () => "" },
      ];
      return outputs[index] ?? outputs[3];
    }),
    readFileToBuffer: vi.fn(async ({ path }) =>
      path.endsWith("model.glb") ? glb : path.endsWith("preview.png") ? png : null,
    ),
    delete: vi.fn(async () => undefined),
  };
}

const script = 'body = box(1) | mat(color="#6699cc")\n';

describe("runBobModelInIsolatedSandbox", () => {
  it("verifies the pinned binary, creates a deny-all microVM, and returns checked GLB and PNG artifacts", async () => {
    const binary = Buffer.from("verified Bob test binary");
    const digest = createHash("sha256").update(binary).digest("hex");
    const sandbox = sandboxFixture();
    const createSandbox = vi.fn(async () => sandbox);
    const fetch = vi.fn(async () => new Response(binary, { status: 200 }));
    const signal = new AbortController().signal;

    const report = await runBobModelInIsolatedSandbox(
      { script },
      { createSandbox, fetch, expectedBinarySha256: digest },
      signal,
    );

    expect(fetch).toHaveBeenCalledOnce();
    expect(createSandbox).toHaveBeenCalledWith({
      persistent: false,
      networkPolicy: "deny-all",
      timeout: BOB_SANDBOX_TIMEOUT_MS,
      resources: { vcpus: 1, memory: 2_048 },
      signal,
    });
    expect(sandbox.writeFiles).toHaveBeenCalledWith([
      { path: "bob", content: binary },
      { path: "model.pipe", content: Buffer.from(script, "utf8") },
    ]);
    expect(sandbox.runCommand).toHaveBeenCalledTimes(5);
    expect(report).toMatchObject({
      status: "built",
      bobVersion: "1.3.3",
      sourceCommit: expect.stringMatching(/^[a-f0-9]{40}$/),
      binarySha256: digest,
      diagnostics: { parts: { body: { watertight: true } }, warnings: [] },
      glb: { filename: "model.glb", meshes: 1, nodes: 1 },
      preview: { filename: "preview.png", width: 400, height: 300 },
      script,
    });
    expect(report.glb?.sha256).toBe(createHash("sha256").update(glbFixture()).digest("hex"));
    expect(report.preview?.sha256).toBe(createHash("sha256").update(pngFixture()).digest("hex"));
    expect(sandbox.delete).toHaveBeenCalledOnce();
  });

  it("retrieves a bounded Bob language reference using fixed CLI arguments", async () => {
    const binary = Buffer.from("verified Bob test binary");
    const digest = createHash("sha256").update(binary).digest("hex");
    const sandbox = sandboxFixture();
    const report = await runBobSpecInIsolatedSandbox(
      { topic: "gear thread" },
      {
        createSandbox: async () => sandbox,
        fetch: async () => new Response(binary, { status: 200 }),
        expectedBinarySha256: digest,
      },
    );
    expect(report).toMatchObject({
      bobVersion: "1.3.3",
      topic: "gear thread",
      output: expect.any(String),
    });
    expect(sandbox.runCommand).toHaveBeenCalledTimes(3);
    expect(sandbox.runCommand).toHaveBeenLastCalledWith(expect.objectContaining({
      cmd: "/vercel/sandbox/bob",
      args: ["spec", "gear", "thread"],
      cwd: "/vercel/sandbox",
    }));
    expect(sandbox.delete).toHaveBeenCalledOnce();
  });

  it("rejects unsafe Bob spec topics before downloading or creating compute", async () => {
    const fetch = vi.fn();
    const createSandbox = vi.fn();
    await expect(runBobSpecInIsolatedSandbox(
      { topic: "gear; cat /etc/passwd" },
      { createSandbox, fetch },
    )).rejects.toThrow("only letters, numbers");
    expect(fetch).not.toHaveBeenCalled();
    expect(createSandbox).not.toHaveBeenCalled();
  });

  it("fails closed on a binary checksum mismatch before creating the sandbox", async () => {
    const createSandbox = vi.fn();
    const reportBinary = Buffer.from("tampered");
    await expect(runBobModelInIsolatedSandbox(
      { script },
      {
        createSandbox,
        fetch: async () => new Response(reportBinary, { status: 200 }),
        expectedBinarySha256: BOB_BINARY_SHA256,
      },
    )).rejects.toThrow("SHA-256 verification failed");
    expect(createSandbox).not.toHaveBeenCalled();
  });

  it("blocks non-watertight output when the caller requests print-ready validation", async () => {
    const binary = Buffer.from("verified Bob test binary");
    const digest = createHash("sha256").update(binary).digest("hex");
    const sandbox = sandboxFixture({ parts: { body: { watertight: false, faces: 50 } } });
    const report = await runBobModelInIsolatedSandbox(
      { script, requireWatertight: true },
      {
        createSandbox: async () => sandbox,
        fetch: async () => new Response(binary, { status: 200 }),
        expectedBinarySha256: digest,
      },
    );
    expect(report.status).toBe("validation_failed");
    expect(report.diagnostics.warnings.at(-1)).toContain("Non-watertight parts: body");
    expect(report.glb).toBeUndefined();
    expect(sandbox.runCommand).toHaveBeenCalledTimes(3);
    expect(sandbox.delete).toHaveBeenCalledOnce();
  });

  it("rejects oversized scripts before downloading or creating compute", async () => {
    const fetch = vi.fn();
    const createSandbox = vi.fn();
    await expect(runBobModelInIsolatedSandbox(
      { script: "x".repeat(100_001) },
      { createSandbox, fetch },
    )).rejects.toThrow("limited to 100000 bytes");
    expect(fetch).not.toHaveBeenCalled();
    expect(createSandbox).not.toHaveBeenCalled();
  });

  it("rejects invalid GLB output and still deletes the sandbox", async () => {
    const binary = Buffer.from("verified Bob test binary");
    const digest = createHash("sha256").update(binary).digest("hex");
    const sandbox = sandboxFixture({ glb: Buffer.from("not a GLB") });
    await expect(runBobModelInIsolatedSandbox(
      { script },
      {
        createSandbox: async () => sandbox,
        fetch: async () => new Response(binary, { status: 200 }),
        expectedBinarySha256: digest,
      },
    )).rejects.toThrow("not a GLB");
    expect(sandbox.delete).toHaveBeenCalledOnce();
  });

  it("rejects a GLB with an invalid binary geometry chunk", async () => {
    const binary = Buffer.from("verified Bob test binary");
    const digest = createHash("sha256").update(binary).digest("hex");
    const invalidGlb = glbFixture();
    const binaryOffset = 20 + invalidGlb.readUInt32LE(12);
    invalidGlb.writeUInt32LE(0, binaryOffset + 4);
    const sandbox = sandboxFixture({ glb: invalidGlb });
    await expect(runBobModelInIsolatedSandbox(
      { script },
      {
        createSandbox: async () => sandbox,
        fetch: async () => new Response(binary, { status: 200 }),
        expectedBinarySha256: digest,
      },
    )).rejects.toThrow("binary geometry chunk is invalid");
    expect(sandbox.delete).toHaveBeenCalledOnce();
  });

  it("rejects artifacts above the bounded attachment budget", async () => {
    const binary = Buffer.from("verified Bob test binary");
    const digest = createHash("sha256").update(binary).digest("hex");
    const sandbox = sandboxFixture({ glb: Buffer.alloc(MAX_BOB_ARTIFACT_BYTES) });
    await expect(runBobModelInIsolatedSandbox(
      { script },
      {
        createSandbox: async () => sandbox,
        fetch: async () => new Response(binary, { status: 200 }),
        expectedBinarySha256: digest,
      },
    )).rejects.toThrow("attachment limit");
    expect(sandbox.delete).toHaveBeenCalledOnce();
  });

  it("deletes the sandbox when the Bob evaluation exits unsuccessfully", async () => {
    const binary = Buffer.from("verified Bob test binary");
    const digest = createHash("sha256").update(binary).digest("hex");
    const sandbox = sandboxFixture();
    let commandIndex = 0;
    vi.mocked(sandbox.runCommand).mockImplementation(async () => {
      const index = commandIndex++;
      return {
        exitCode: index < 2 ? 0 : 1,
        stdout: async () => index === 1 ? "bob 1.3.3\n" : "",
        stderr: async () => index === 2 ? "syntax error" : "",
      };
    });
    await expect(runBobModelInIsolatedSandbox(
      { script },
      {
        createSandbox: async () => sandbox,
        fetch: async () => new Response(binary, { status: 200 }),
        expectedBinarySha256: digest,
      },
    )).rejects.toThrow("Bob model evaluation failed");
    expect(sandbox.delete).toHaveBeenCalledOnce();
  });
});
