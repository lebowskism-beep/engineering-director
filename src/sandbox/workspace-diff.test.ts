import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { getWorkspaceDiff } from "./workspace-diff.js";
import type { WorkspaceBaselineRecord } from "./workspace-baseline.js";

const repository = "acme/app";
const commitSha = "a".repeat(40);
const original = "before\n";

function baseline(content = original): WorkspaceBaselineRecord {
  return {
    commitSha,
    sha256: createHash("sha256").update(content, "utf8").digest("hex"),
    sizeBytes: Buffer.byteLength(content, "utf8"),
  };
}

function source(content = original, ref = commitSha, path = "README.md") {
  return {
    repository,
    path,
    ref,
    sizeBytes: Buffer.byteLength(content, "utf8"),
    content,
  };
}

describe("getWorkspaceDiff", () => {
  it("re-fetches the immutable GitHub baseline and compares it without a baseline file", async () => {
    const readFile = vi.fn(async () => source());
    const readWorkspaceFile = vi.fn(async () => "after\n");
    const run = vi.fn(async () => ({
      exitCode: 1,
      stdout: "--- README.md (baseline aaaaaaa)\n+++ README.md (workspace)\n",
      stderr: "",
    }));

    const result = await getWorkspaceDiff(
      { repository, path: "README.md", baseline: baseline() },
      { readFile, readWorkspaceFile, run },
    );

    expect(readFile).toHaveBeenCalledWith(repository, "README.md", commitSha);
    expect(readWorkspaceFile).toHaveBeenCalledWith("projects/acme/app/README.md");
    expect(run).toHaveBeenCalledWith(
      "printf '%s' 'before\n' | diff -u --label 'README.md (baseline aaaaaaa)' --label 'README.md (workspace)' - 'projects/acme/app/README.md'",
    );
    expect(result).toMatchObject({ changed: true, diff: expect.stringContaining("--- README.md") });
  });

  it("shell-quotes baseline content and working paths containing apostrophes", async () => {
    const run = vi.fn(async (_command: string) => ({ exitCode: 0, stdout: "", stderr: "" }));
    await getWorkspaceDiff(
      { repository, path: "notes/owner's file.md", baseline: baseline("it's safe\n") },
      {
        readFile: async (_repository, path, ref) => source("it's safe\n", ref, path),
        readWorkspaceFile: async () => "it's safe\n",
        run,
      },
    );
    expect(run.mock.calls[0][0]).toContain("'it'\\''s safe\n'");
    expect(run.mock.calls[0][0]).toContain("'projects/acme/app/notes/owner'\\''s file.md'");
  });

  it("returns unchanged when diff exits successfully", async () => {
    const result = await getWorkspaceDiff(
      { repository, path: "README.md", baseline: baseline() },
      {
        readFile: async () => source(),
        readWorkspaceFile: async () => original,
        run: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      },
    );
    expect(result).toMatchObject({ changed: false, diff: "" });
  });

  it("rejects missing working files", async () => {
    const run = vi.fn();
    await expect(getWorkspaceDiff(
      { repository, path: "README.md", baseline: baseline() },
      {
        readFile: async () => source(),
        readWorkspaceFile: async () => null,
        run,
      },
    )).rejects.toThrow("workspace file is missing");
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects altered or mismatched GitHub baselines before diffing", async () => {
    const run = vi.fn();
    await expect(getWorkspaceDiff(
      { repository, path: "README.md", baseline: baseline() },
      {
        readFile: async () => source("tampered baseline\n"),
        readWorkspaceFile: async () => "after\n",
        run,
      },
    )).rejects.toThrow("matches trusted session metadata");
    await expect(getWorkspaceDiff(
      { repository, path: "README.md", baseline: baseline() },
      {
        readFile: async () => source(original, "b".repeat(40)),
        readWorkspaceFile: async () => "after\n",
        run,
      },
    )).rejects.toThrow("recorded immutable commit");
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects malformed trusted metadata and unsafe paths", async () => {
    const readFile = vi.fn();
    const run = vi.fn();
    await expect(getWorkspaceDiff(
      { repository, path: "README.md", baseline: { ...baseline(), sha256: "bad" } },
      { readFile, readWorkspaceFile: async () => "after", run },
    )).rejects.toThrow("metadata is malformed");
    await expect(getWorkspaceDiff(
      { repository, path: "../outside", baseline: baseline() },
      { readFile, readWorkspaceFile: async () => "after", run },
    )).rejects.toThrow();
    expect(readFile).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects diff failures and output beyond the review limit", async () => {
    await expect(getWorkspaceDiff(
      { repository, path: "README.md", baseline: baseline() },
      {
        readFile: async () => source(),
        readWorkspaceFile: async () => "after",
        run: async () => ({ exitCode: 2, stdout: "", stderr: "diff error" }),
      },
    )).rejects.toThrow("Workspace diff failed");
    await expect(getWorkspaceDiff(
      { repository, path: "README.md", baseline: baseline() },
      {
        readFile: async () => source(),
        readWorkspaceFile: async () => "after",
        run: async () => ({ exitCode: 1, stdout: "x".repeat(220_001), stderr: "" }),
      },
    )).rejects.toThrow("220 KB");
  });
  it("reviews newly created files against an empty baseline without a GitHub fetch", async () => {
    const readFile = vi.fn();
    const run = vi.fn(async (command: string) => ({
      exitCode: 1,
      stdout: "--- (new file)\n+++ README.md (workspace)\n",
      stderr: "",
    }));
    const result = await getWorkspaceDiff(
      { repository, path: "README.md", baseline: null },
      {
        readFile,
        readWorkspaceFile: async () => "new content\n",
        run,
      },
    );
    expect(readFile).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(
      "diff -u --label '(new file)' --label 'README.md (workspace)' /dev/null 'projects/acme/app/README.md'",
    );
    expect(result).toMatchObject({ changed: true, diff: expect.stringContaining("(new file)") });
  });

});
