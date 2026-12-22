import { describe, expect, it, vi } from "vitest";
import getWorkspaceDiff from "../../agent/tools/get_workspace_diff.js";

describe("get_workspace_diff", () => {
  it("returns a unified diff for a changed staged file", async () => {
    const readTextFile = vi.fn()
      .mockResolvedValueOnce("before\n")
      .mockResolvedValueOnce("after\n");
    const run = vi.fn(async () => ({ exitCode: 1, stdout: "--- before\n+++ after\n", stderr: "" }));
    const ctx = { getSandbox: async () => ({ readTextFile, run }) } as never;

    const result = await getWorkspaceDiff.execute(
      { repository: "acme/app", path: "README.md" },
      ctx,
    );

    expect(run).toHaveBeenCalledWith({
      command: "diff -u -- 'projects/acme/app/.engineering-director/baseline/README.md' 'projects/acme/app/README.md'",
    });
    expect(result).toMatchObject({ changed: true, diff: "--- before\n+++ after\n" });
  });

  it("shell-quotes filenames containing apostrophes", async () => {
    const readTextFile = vi.fn().mockResolvedValue("content\n");
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const ctx = { getSandbox: async () => ({ readTextFile, run }) } as never;

    await getWorkspaceDiff.execute(
      { repository: "acme/app", path: "notes/owner's file.md" },
      ctx,
    );

    expect(run).toHaveBeenCalledWith({
      command: "diff -u -- 'projects/acme/app/.engineering-director/baseline/notes/owner'\\''s file.md' 'projects/acme/app/notes/owner'\\''s file.md'",
    });
  });

  it("reports an unchanged file without returning a diff", async () => {
    const readTextFile = vi.fn().mockResolvedValue("same\n");
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const ctx = { getSandbox: async () => ({ readTextFile, run }) } as never;

    const result = await getWorkspaceDiff.execute(
      { repository: "acme/app", path: "README.md" },
      ctx,
    );

    expect(result).toMatchObject({ changed: false, diff: "" });
  });

  it("rejects files that have not been staged", async () => {
    const readTextFile = vi.fn().mockResolvedValueOnce(null);
    const run = vi.fn();
    const ctx = { getSandbox: async () => ({ readTextFile, run }) } as never;

    await expect(getWorkspaceDiff.execute(
      { repository: "acme/app", path: "README.md" },
      ctx,
    )).rejects.toThrow("must be staged");
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects unsafe paths before opening the sandbox", async () => {
    const getSandbox = vi.fn();
    const ctx = { getSandbox } as never;

    await expect(getWorkspaceDiff.execute(
      { repository: "acme/app", path: "../outside" },
      ctx,
    )).rejects.toThrow();
    expect(getSandbox).not.toHaveBeenCalled();
  });
});
