import { afterEach, describe, expect, it, vi } from "vitest";
import runNodeTests from "../../agent/tools/run_node_tests.js";

type ToolResult = Awaited<ReturnType<typeof runNodeTests.execute>>;
type PlainToolResult = Extract<ToolResult, { repository: string }>;

async function execute(input: { repository: string }, ctx: never): Promise<PlainToolResult> {
  return await runNodeTests.execute(input, ctx) as PlainToolResult;
}

function stream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

function child(exitCode: number, stdout = "", stderr = "") {
  return {
    stdout: stream(stdout),
    stderr: stream(stderr),
    wait: async () => ({ exitCode }),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("run_node_tests tool", () => {
  it("refuses to execute in the constrained local fallback", async () => {
    vi.stubEnv("VERCEL", "0");
    const getSandbox = vi.fn();
    const ctx = { getSandbox } as never;

    await expect(execute({ repository: "acme/app" }, ctx))
      .rejects.toThrow("hosted Vercel Sandbox");
    expect(getSandbox).not.toHaveBeenCalled();
  });

  it("uses only the fixed Node test command in the repository workspace", async () => {
    vi.stubEnv("VERCEL", "1");
    const spawn = vi.fn(async (_input: unknown) => child(0, "tests passed"));
    const ctx = {
      getSandbox: async () => ({ spawn, resolvePath: (path: string) => `/workspace/${path}` }),
      abortSignal: new AbortController().signal,
    } as never;

    const result = await execute({ repository: "acme/app" }, ctx);

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
      command: "node --test --test-reporter=dot",
      workingDirectory: "/workspace/projects/acme/app",
    }));
    expect(spawn.mock.calls[0][0]).toHaveProperty("signal");
    expect(result).toMatchObject({
      repository: "acme/app",
      status: "passed",
      exitCode: 0,
      outputTruncated: false,
    });
  });

  it("reports non-zero exit codes as failures", async () => {
    vi.stubEnv("VERCEL", "1");
    const spawn = vi.fn(async (_input: unknown) => child(1, "failed", "assertion error"));
    const ctx = {
      getSandbox: async () => ({ spawn, resolvePath: (path: string) => `/workspace/${path}` }),
      abortSignal: new AbortController().signal,
    } as never;

    const result = await execute({ repository: "acme/app" }, ctx);
    expect(result).toMatchObject({ status: "failed", exitCode: 1 });
  });

  it("bounds stdout and stderr while streaming", async () => {
    vi.stubEnv("VERCEL", "1");
    const spawn = vi.fn(async (_input: unknown) => child(0, "x".repeat(20_000), "y".repeat(20_000)));
    const ctx = {
      getSandbox: async () => ({ spawn, resolvePath: (path: string) => `/workspace/${path}` }),
      abortSignal: new AbortController().signal,
    } as never;

    const result = await execute({ repository: "acme/app" }, ctx);
    expect(result.outputTruncated).toBe(true);
    expect(Buffer.byteLength(result.stdout, "utf8")).toBeLessThan(16_100);
    expect(Buffer.byteLength(result.stderr, "utf8")).toBeLessThan(16_100);
  });

  it("rejects unsafe repository targets before opening the sandbox", async () => {
    vi.stubEnv("VERCEL", "1");
    const getSandbox = vi.fn();
    const ctx = { getSandbox } as never;

    await expect(execute({ repository: "https://evil.example/acme/app" }, ctx))
      .rejects.toThrow();
    expect(getSandbox).not.toHaveBeenCalled();
  });

  it("reports turn cancellation without exposing sandbox errors", async () => {
    vi.stubEnv("VERCEL", "1");
    const controller = new AbortController();
    const spawn = vi.fn(async (_input: unknown) => {
      controller.abort();
      throw new Error("sandbox internals");
    });
    const ctx = {
      getSandbox: async () => ({ spawn, resolvePath: (path: string) => `/workspace/${path}` }),
      abortSignal: controller.signal,
    } as never;

    await expect(execute({ repository: "acme/app" }, ctx))
      .rejects.toThrow("cancelled");
  });
});
