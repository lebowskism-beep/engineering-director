import { describe, expect, it, vi } from "vitest";
import { stageRepositoryFile } from "./stage-repository-file.js";

const commitSha = "a".repeat(40);

describe("stageRepositoryFile", () => {
  it("fetches at an immutable commit and preserves baseline plus working copy", async () => {
    const readFile = vi.fn(async () => ({ content: "export const answer = 42;\n" }));
    const readWorkspaceFile = vi.fn(async () => null);
    const writeFile = vi.fn(async () => undefined);

    const result = await stageRepositoryFile(
      { repository: "acme/app", path: "src/index.ts", commitSha },
      { readFile, readWorkspaceFile, writeFile, assertCapacity: async () => undefined },
    );

    expect(readFile).toHaveBeenCalledWith("acme/app", "src/index.ts", commitSha);
    expect(writeFile).toHaveBeenNthCalledWith(1, {
      path: "projects/acme/app/.engineering-director/baseline/src/index.ts",
      content: "export const answer = 42;\n",
    });
    expect(writeFile).toHaveBeenNthCalledWith(2, {
      path: "projects/acme/app/src/index.ts",
      content: "export const answer = 42;\n",
    });
    expect(result).toMatchObject({
      repository: "acme/app",
      commitSha,
      staged: true,
      sizeBytes: 26,
      location: "projects/acme/app/src/index.ts",
      baselineLocation: "projects/acme/app/.engineering-director/baseline/src/index.ts",
    });
  });

  it("recovers an interrupted stage when the baseline exists but the working copy does not", async () => {
    const source = "source";
    const readFile = vi.fn(async () => ({ content: source }));
    const readWorkspaceFile = vi.fn()
      .mockResolvedValueOnce(source)
      .mockResolvedValueOnce(null);
    const writeFile = vi.fn(async () => undefined);

    const result = await stageRepositoryFile(
      { repository: "acme/app", path: "README.md", commitSha },
      { readFile, readWorkspaceFile, writeFile, assertCapacity: async () => undefined },
    );

    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith({
      path: "projects/acme/app/README.md",
      content: source,
    });
    expect(result.staged).toBe(true);
  });

  it("refuses to overwrite an existing working file with local edits", async () => {
    const readFile = vi.fn(async () => ({ content: "original" }));
    const readWorkspaceFile = vi.fn()
      .mockResolvedValueOnce("original")
      .mockResolvedValueOnce("edited");
    const writeFile = vi.fn();

    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "README.md", commitSha },
      { readFile, readWorkspaceFile, writeFile, assertCapacity: async () => undefined },
    )).rejects.toThrow("local edits");
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("rejects a different source revision when a baseline already exists", async () => {
    const readFile = vi.fn(async () => ({ content: "new source" }));
    const readWorkspaceFile = vi.fn(async () => "old source");
    const writeFile = vi.fn();

    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "README.md", commitSha },
      { readFile, readWorkspaceFile, writeFile, assertCapacity: async () => undefined },
    )).rejects.toThrow("different baseline");
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("refuses to overwrite an unstaged workspace file", async () => {
    const readFile = vi.fn(async () => ({ content: "source" }));
    const readWorkspaceFile = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("local file");
    const writeFile = vi.fn();

    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "README.md", commitSha },
      { readFile, readWorkspaceFile, writeFile, assertCapacity: async () => undefined },
    )).rejects.toThrow("already exists");
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("rejects branch names and abbreviated commit hashes before fetching", async () => {
    const readFile = vi.fn();
    const readWorkspaceFile = vi.fn();
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "README.md", commitSha: "main" },
      { readFile, readWorkspaceFile, writeFile, assertCapacity: async () => undefined },
    )).rejects.toThrow("40-character commit SHA");
    expect(readFile).not.toHaveBeenCalled();
    expect(readWorkspaceFile).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("rejects unsafe paths before fetching", async () => {
    const readFile = vi.fn();
    const readWorkspaceFile = vi.fn();
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "../secrets", commitSha },
      { readFile, readWorkspaceFile, writeFile, assertCapacity: async () => undefined },
    )).rejects.toThrow();
    expect(readFile).not.toHaveBeenCalled();
  });

  it("rejects oversized content and does not write it", async () => {
    const readFile = vi.fn(async () => ({ content: "x".repeat(100_001) }));
    const readWorkspaceFile = vi.fn();
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "large.txt", commitSha },
      { readFile, readWorkspaceFile, writeFile, assertCapacity: async () => undefined },
    )).rejects.toThrow("100 KB");
    expect(readWorkspaceFile).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });
  it("checks aggregate quota for both the baseline and working copy before writing", async () => {
    const source = "source";
    const events: string[] = [];
    const assertCapacity = vi.fn(async () => { events.push("quota"); });
    const writeFile = vi.fn(async () => { events.push("write"); });
    await stageRepositoryFile(
      { repository: "acme/app", path: "README.md", commitSha },
      {
        readFile: async () => ({ content: source }),
        readWorkspaceFile: async () => null,
        writeFile,
        assertCapacity,
      },
    );
    expect(assertCapacity).toHaveBeenCalledWith({
      additionalBytes: Buffer.byteLength(source, "utf8") * 2,
      additionalFiles: 2,
    });
    expect(events).toEqual(["quota", "write", "write"]);
  });

  it("does not write staged files when the aggregate quota rejects the stage", async () => {
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "README.md", commitSha },
      {
        readFile: async () => ({ content: "source" }),
        readWorkspaceFile: async () => null,
        writeFile,
        assertCapacity: async () => { throw new Error("Workspace storage limit reached"); },
      },
    )).rejects.toThrow("Workspace storage limit");
    expect(writeFile).not.toHaveBeenCalled();
  });

});
