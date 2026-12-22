import { describe, expect, it, vi } from "vitest";
import {
  ISOLATED_SANDBOX_TIMEOUT_MS,
  ISOLATED_TEST_TIMEOUT_MS,
  MAX_ISOLATED_TEST_OUTPUT_BYTES,
  runNodeTestsInIsolatedSandbox,
  type IsolatedNodeTestSandbox,
} from "./isolated-node-tests.js";

function sandboxFixture(exitCode = 0): IsolatedNodeTestSandbox {
  return {
    writeFiles: vi.fn(async () => undefined),
    runCommand: vi.fn(async (options) => {
      options.stdout.end("node test output\n");
      options.stderr.end("");
      return { exitCode };
    }),
    delete: vi.fn(async () => undefined),
  };
}

const repository = "acme/app";
const files = [
  { path: "package.json", content: JSON.stringify({ name: "fixture", version: "1.0.0" }) },
  { path: "test/basic.test.js", content: "import test from 'node:test'; test('works', () => {});\n" },
];

describe("runNodeTestsInIsolatedSandbox", () => {
  it("creates a fresh deny-all microVM, transfers only project files, and runs fixed Node test discovery", async () => {
    const sandbox = sandboxFixture();
    const createSandbox = vi.fn(async () => sandbox);
    const signal = new AbortController().signal;

    const report = await runNodeTestsInIsolatedSandbox(
      { repository, files },
      { createSandbox },
      signal,
    );

    expect(createSandbox).toHaveBeenCalledWith({
      persistent: false,
      networkPolicy: "deny-all",
      timeout: ISOLATED_SANDBOX_TIMEOUT_MS,
      resources: { vcpus: 1 },
      signal,
    });
    expect(sandbox.writeFiles).toHaveBeenCalledWith([
      {
        path: "/vercel/sandbox/project/package.json",
        content: Buffer.from(files[0].content, "utf8"),
      },
      {
        path: "/vercel/sandbox/project/test/basic.test.js",
        content: Buffer.from(files[1].content, "utf8"),
      },
    ]);
    expect(sandbox.runCommand).toHaveBeenCalledWith(expect.objectContaining({
      cmd: "node",
      args: ["--test", "--test-reporter=dot"],
      cwd: "/vercel/sandbox/project",
      timeoutMs: ISOLATED_TEST_TIMEOUT_MS,
      signal,
    }));
    expect(report).toMatchObject({
      status: "passed",
      exitCode: 0,
      stdout: "node test output\n",
      stderr: "",
      filesTransferred: 2,
      bytesTransferred: files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0),
    });
    expect(sandbox.delete).toHaveBeenCalledTimes(1);
  });

  it("blocks dependency manifests without creating a sandbox or installing packages", async () => {
    const createSandbox = vi.fn();
    const report = await runNodeTestsInIsolatedSandbox(
      {
        repository,
        files: [
          ...files,
          { path: "package.json", content: JSON.stringify({
            name: "fixture",
            dependencies: { zod: "^4.0.0" },
          }) },
        ],
      },
      { createSandbox },
    );
    expect(report.status).toBe("blocked");
    expect(report.reason).toContain("does not install dependencies");
    expect(createSandbox).not.toHaveBeenCalled();
  });

  it("blocks malformed dependency manifests and unsupported test layouts", async () => {
    const createSandbox = vi.fn();
    const malformed = await runNodeTestsInIsolatedSandbox(
      { repository, files: [{ path: "package.json", content: "{" }, files[1]] },
      { createSandbox },
    );
    expect(malformed.status).toBe("blocked");
    expect(malformed.reason).toContain("does not install dependencies");

    const noTests = await runNodeTestsInIsolatedSandbox(
      { repository, files: [{ path: "src/index.js", content: "export const ok = true;" }] },
      { createSandbox },
    );
    expect(noTests.status).toBe("blocked");
    expect(noTests.reason).toContain("No supported JavaScript");
    expect(createSandbox).not.toHaveBeenCalled();
  });

  it("blocks credential-bearing file paths before transfer", async () => {
    const createSandbox = vi.fn();
    const report = await runNodeTestsInIsolatedSandbox(
      {
        repository,
        files: [
          ...files,
          { path: ".env.production", content: "API_KEY=not-a-real-key" },
        ],
      },
      { createSandbox },
    );
    expect(report.status).toBe("blocked");
    expect(report.reason).toContain("may hold credentials");
    expect(createSandbox).not.toHaveBeenCalled();
  });

  it("blocks unsafe paths, duplicate paths, oversized files, and oversized workspaces", async () => {
    const createSandbox = vi.fn();
    const unsafe = await runNodeTestsInIsolatedSandbox(
      { repository, files: [{ path: "../escape.test.js", content: "test" }] },
      { createSandbox },
    );
    expect(unsafe.status).toBe("blocked");
    expect(unsafe.reason).toContain("invalid file path");

    const duplicate = await runNodeTestsInIsolatedSandbox(
      { repository, files: [files[1], files[1]] },
      { createSandbox },
    );
    expect(duplicate.status).toBe("blocked");
    expect(duplicate.reason).toContain("duplicate file paths");

    const oversizedFile = await runNodeTestsInIsolatedSandbox(
      { repository, files: [{ path: "test/large.test.js", content: "x".repeat(100_001) }] },
      { createSandbox },
    );
    expect(oversizedFile.status).toBe("blocked");
    expect(oversizedFile.reason).toContain("invalid file path or non-text file");

    const oversizedWorkspace = await runNodeTestsInIsolatedSandbox(
      {
        repository,
        files: [
          { path: "test/a.test.js", content: "a".repeat(60_000) },
          { path: "test/b.test.js", content: "b".repeat(60_000) },
          { path: "test/c.test.js", content: "c".repeat(60_000) },
          { path: "test/d.test.js", content: "d".repeat(60_000) },
          { path: "test/e.test.js", content: "e".repeat(60_000) },
          { path: "test/f.test.js", content: "f".repeat(60_000) },
          { path: "test/g.test.js", content: "g".repeat(60_000) },
          { path: "test/h.test.js", content: "h".repeat(60_000) },
          { path: "test/i.test.js", content: "i".repeat(60_000) },
          { path: "test/j.test.js", content: "j".repeat(60_000) },
          { path: "test/k.test.js", content: "k".repeat(60_000) },
          { path: "test/l.test.js", content: "l".repeat(60_000) },
          { path: "test/m.test.js", content: "m".repeat(60_000) },
          { path: "test/n.test.js", content: "n".repeat(60_000) },
          { path: "test/o.test.js", content: "o".repeat(60_000) },
          { path: "test/p.test.js", content: "p".repeat(60_000) },
          { path: "test/q.test.js", content: "q".repeat(60_000) },
          { path: "test/r.test.js", content: "r".repeat(60_000) },
          { path: "test/s.test.js", content: "s".repeat(60_000) },
          { path: "test/t.test.js", content: "t".repeat(60_000) },
          { path: "test/u.test.js", content: "u".repeat(60_000) },
          { path: "test/v.test.js", content: "v".repeat(60_000) },
          { path: "test/w.test.js", content: "w".repeat(60_000) },
          { path: "test/x.test.js", content: "x".repeat(60_000) },
          { path: "test/y.test.js", content: "y".repeat(60_000) },
          { path: "test/z.test.js", content: "z".repeat(60_000) },
          { path: "test/aa.test.js", content: "a".repeat(60_000) },
          { path: "test/bb.test.js", content: "b".repeat(60_000) },
          { path: "test/cc.test.js", content: "c".repeat(60_000) },
          { path: "test/dd.test.js", content: "d".repeat(60_000) },
          { path: "test/ee.test.js", content: "e".repeat(60_000) },
          { path: "test/ff.test.js", content: "f".repeat(60_000) },
          { path: "test/gg.test.js", content: "g".repeat(60_000) },
          { path: "test/hh.test.js", content: "h".repeat(60_000) },
        ],
      },
      { createSandbox },
    );
    expect(oversizedWorkspace.status).toBe("blocked");
    expect(oversizedWorkspace.reason).toContain("20 MB");
    expect(createSandbox).not.toHaveBeenCalled();
  });

  it("caps stdout and stderr independently while draining both streams", async () => {
    const sandbox: IsolatedNodeTestSandbox = {
      writeFiles: vi.fn(async () => undefined),
      runCommand: vi.fn(async (options) => {
        options.stdout.end("o".repeat(MAX_ISOLATED_TEST_OUTPUT_BYTES + 20));
        options.stderr.end("e".repeat(MAX_ISOLATED_TEST_OUTPUT_BYTES + 30));
        return { exitCode: 1 };
      }),
      delete: vi.fn(async () => undefined),
    };
    const report = await runNodeTestsInIsolatedSandbox(
      { repository, files },
      { createSandbox: async () => sandbox },
    );
    expect(report.status).toBe("failed");
    expect(report.stdout).toHaveLength(MAX_ISOLATED_TEST_OUTPUT_BYTES);
    expect(report.stderr).toHaveLength(MAX_ISOLATED_TEST_OUTPUT_BYTES);
    expect(report.stdoutTruncated).toBe(true);
    expect(report.stderrTruncated).toBe(true);
  });

  it("deletes the sandbox when writing or executing tests fails", async () => {
    const writeFailure: IsolatedNodeTestSandbox = {
      writeFiles: vi.fn(async () => { throw new Error("write failed"); }),
      runCommand: vi.fn(),
      delete: vi.fn(async () => undefined),
    };
    await expect(runNodeTestsInIsolatedSandbox(
      { repository, files },
      { createSandbox: async () => writeFailure },
    )).rejects.toThrow("write failed");
    expect(writeFailure.delete).toHaveBeenCalledTimes(1);

    const commandFailure: IsolatedNodeTestSandbox = {
      writeFiles: vi.fn(async () => undefined),
      runCommand: vi.fn(async () => { throw new Error("command failed"); }),
      delete: vi.fn(async () => undefined),
    };
    await expect(runNodeTestsInIsolatedSandbox(
      { repository, files },
      { createSandbox: async () => commandFailure },
    )).rejects.toThrow("command failed");
    expect(commandFailure.delete).toHaveBeenCalledTimes(1);
  });
});
