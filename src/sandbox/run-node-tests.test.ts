import { afterEach, describe, expect, it, vi } from "vitest";
import runNodeTests from "../../agent/tools/run_node_tests.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("run_node_tests tool", () => {
  it("refuses to execute in the constrained local fallback", async () => {
    vi.stubEnv("VERCEL", "0");
    const getSandbox = vi.fn();
    const ctx = { getSandbox } as never;

    await expect(runNodeTests.execute({ repository: "acme/app" }, ctx))
      .rejects.toThrow("hosted Vercel Sandbox");
    expect(getSandbox).not.toHaveBeenCalled();
  });

  it("uses only the fixed Node test command in the repository workspace", async () => {
    vi.stubEnv("VERCEL", "1");
    const run = vi.fn(async () => ({
      exitCode: 0,
      stdout: "tests passed",
      stderr: "",
      durationMs: 125,
    }));
    const ctx = {
      getSandbox: async () => ({ run }),
      abortSignal: new AbortController().signal,
    } as never;

    const result = await runNodeTests.execute({ repository: "acme/app" }, ctx);

    expect(run).toHaveBeenCalledTimes(1);
    const call = run.mock.calls[0][0] as Record<string, unknown>;
    expect(call).toMatchObject({
      command: "node",
      args: ["--test", "--test-reporter=dot"],
      cwd: "projects/acme/app",
    });
    expect(call).toHaveProperty("abortSignal");
    expect(result).toMatchObject({
      repository: "acme/app",
      status: "passed",
      exitCode: 0,
      durationMs: 125,
      outputTruncated: false,
    });
  });

  it("reports non-zero exit codes as failures", async () => {
    vi.stubEnv("VERCEL", "1");
    const run = vi.fn(async () => ({
      exitCode: 1,
      stdout: "failed",
      stderr: "assertion error",
    }));
    const ctx = {
      getSandbox: async () => ({ run }),
      abortSignal: new AbortController().signal,
    } as never;

    const result = await runNodeTests.execute({ repository: "acme/app" }, ctx);
    expect(result).toMatchObject({ status: "failed", exitCode: 1 });
  });

  it("bounds returned stdout and stderr", async () => {
    vi.stubEnv("VERCEL", "1");
    const run = vi.fn(async () => ({
      exitCode: 0,
      stdout: "x".repeat(20_000),
      stderr: "",
    }));
    const ctx = {
      getSandbox: async () => ({ run }),
      abortSignal: new AbortController().signal,
    } as never;

    const result = await runNodeTests.execute({ repository: "acme/app" }, ctx);
    expect(result.outputTruncated).toBe(true);
    expect(Buffer.byteLength(result.stdout, "utf8")).toBeLessThan(16_100);
  });

  it("rejects unsafe repository targets before opening the sandbox", async () => {
    vi.stubEnv("VERCEL", "1");
    const getSandbox = vi.fn();
    const ctx = { getSandbox } as never;

    await expect(runNodeTests.execute({ repository: "https://evil.example/acme/app" }, ctx))
      .rejects.toThrow();
    expect(getSandbox).not.toHaveBeenCalled();
  });

  it("reports turn cancellation without exposing sandbox errors", async () => {
    vi.stubEnv("VERCEL", "1");
    const controller = new AbortController();
    const run = vi.fn(async () => {
      controller.abort();
      throw new Error("sandbox internals");
    });
    const ctx = {
      getSandbox: async () => ({ run }),
      abortSignal: controller.signal,
    } as never;

    await expect(runNodeTests.execute({ repository: "acme/app" }, ctx))
      .rejects.toThrow("cancelled");
  });
});
