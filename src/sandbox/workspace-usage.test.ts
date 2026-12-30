import { describe, expect, it, vi } from "vitest";
import {
  assertWorkspaceCapacity,
  MAX_WORKSPACE_FILES,
  MAX_WORKSPACE_TOTAL_BYTES,
  measureWorkspaceUsage,
} from "./workspace-usage.js";

describe("measureWorkspaceUsage", () => {
  it("runs fixed read-only measurement commands under the repository root", async () => {
    const run = vi.fn(async () => ({
      exitCode: 0,
      stdout: "12345\tprojects/acme/app\n7\n",
      stderr: "",
    }));
    const result = await measureWorkspaceUsage({ run }, "acme/app");

    expect(run).toHaveBeenCalledWith({
      command: "mkdir -p -- 'projects/acme/app' && du -sb -- 'projects/acme/app' && find 'projects/acme/app' -type f | wc -l",
    });
    expect(result).toEqual({ totalBytes: 12345, fileCount: 7 });
  });

  it("quotes repository path segments before passing them to the fixed command", async () => {
    const run = vi.fn(async () => ({
      exitCode: 0,
      stdout: "0\tprojects/acme/my-app\n0\n",
      stderr: "",
    }));
    await measureWorkspaceUsage({ run }, "acme/my-app");
    expect(run).toHaveBeenCalledWith({
      command: "mkdir -p -- 'projects/acme/my-app' && du -sb -- 'projects/acme/my-app' && find 'projects/acme/my-app' -type f | wc -l",
    });
  });

  it("fails closed when measurement fails or output is malformed", async () => {
    await expect(measureWorkspaceUsage({
      run: async () => ({ exitCode: 1, stdout: "", stderr: "error" }),
    }, "acme/app")).rejects.toThrow("refusing the write");

    await expect(measureWorkspaceUsage({
      run: async () => ({ exitCode: 0, stdout: "unknown\n", stderr: "" }),
    }, "acme/app")).rejects.toThrow("invalid result");
  });

  it("rejects invalid repository targets before running a command", async () => {
    const run = vi.fn();
    await expect(measureWorkspaceUsage({ run }, "https://evil.example/acme/app")).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("assertWorkspaceCapacity", () => {
  it("accepts work within both limits", () => {
    expect(() => assertWorkspaceCapacity({
      usage: { totalBytes: 1_000, fileCount: 2 },
      additionalBytes: 1_000,
      additionalFiles: 2,
    })).not.toThrow();
  });

  it("rejects writes that exceed the aggregate byte limit", () => {
    expect(() => assertWorkspaceCapacity({
      usage: { totalBytes: MAX_WORKSPACE_TOTAL_BYTES, fileCount: 0 },
      additionalBytes: 1,
      additionalFiles: 0,
    })).toThrow("20 MB");
  });

  it("rejects writes that exceed the aggregate file limit", () => {
    expect(() => assertWorkspaceCapacity({
      usage: { totalBytes: 0, fileCount: MAX_WORKSPACE_FILES },
      additionalBytes: 0,
      additionalFiles: 1,
    })).toThrow("400 files");
  });
});
