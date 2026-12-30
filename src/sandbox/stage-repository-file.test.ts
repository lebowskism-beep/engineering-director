import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { stageRepositoryFile, type RepositoryFileContent } from "./stage-repository-file.js";
import type { WorkspaceBaselineRecord } from "./workspace-baseline.js";

const commitSha = "a".repeat(40);
const oldCommitSha = "b".repeat(40);
const repository = "acme/app";
const pathName = "src/index.ts";

function source(
  ref: string,
  content: string,
  overrides: Partial<RepositoryFileContent> = {},
): RepositoryFileContent {
  return {
    repository,
    path: pathName,
    ref,
    sizeBytes: Buffer.byteLength(content, "utf8"),
    content,
    ...overrides,
  };
}

function record(ref: string, content: string): WorkspaceBaselineRecord {
  return {
    commitSha: ref,
    sha256: createHash("sha256").update(content, "utf8").digest("hex"),
    sizeBytes: Buffer.byteLength(content, "utf8"),
  };
}

describe("stageRepositoryFile", () => {
  it("stages one working copy and stores only baseline metadata in trusted state", async () => {
    const content = "export const answer = 42;\n";
    const readFile = vi.fn(async () => source(commitSha, content));
    const readWorkspaceFile = vi.fn(async () => null);
    const writeFile = vi.fn(async () => undefined);
    const setBaseline = vi.fn();

    const result = await stageRepositoryFile(
      { repository, path: pathName, commitSha },
      {
        readFile,
        readWorkspaceFile,
        writeFile,
        getBaseline: () => undefined,
        setBaseline,
        registerWorkspaceFile: vi.fn(),
        assertCapacity: async () => undefined,
      },
    );

    expect(readFile).toHaveBeenCalledWith(repository, pathName, commitSha);
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith({
      path: "projects/acme/app/src/index.ts",
      content,
    });
    expect(setBaseline).toHaveBeenCalledWith(repository, pathName, record(commitSha, content));
    expect(result).toMatchObject({
      repository,
      commitSha,
      staged: true,
      sizeBytes: Buffer.byteLength(content, "utf8"),
      location: "projects/acme/app/src/index.ts",
    });
    expect(result).not.toHaveProperty("baselineLocation");
  });

  it("recovers an interrupted stage when the working file already equals the requested source", async () => {
    const content = "source";
    const setBaseline = vi.fn();
    const writeFile = vi.fn();
    await stageRepositoryFile(
      { repository, path: "README.md", commitSha },
      {
        readFile: async (_repository, path, ref) => ({
          repository,
          path,
          ref,
          sizeBytes: Buffer.byteLength(content),
          content,
        }),
        readWorkspaceFile: async () => content,
        writeFile,
        getBaseline: () => undefined,
        setBaseline,
        registerWorkspaceFile: vi.fn(),
        assertCapacity: async () => undefined,
      },
    );
    expect(setBaseline).toHaveBeenCalledWith(repository, "README.md", record(commitSha, content));
    expect(writeFile).toHaveBeenCalledWith({
      path: "projects/acme/app/README.md",
      content,
    });
  });

  it("restages only when the current working file still matches the previous immutable baseline", async () => {
    const previous = "old source";
    const next = "new source";
    const readFile = vi.fn(async (_repository: string, path: string, ref: string) =>
      source(ref, ref === oldCommitSha ? previous : next, { path }),
    );
    const writeFile = vi.fn();
    const setBaseline = vi.fn();
    const result = await stageRepositoryFile(
      { repository, path: pathName, commitSha },
      {
        readFile,
        readWorkspaceFile: async () => previous,
        writeFile,
        getBaseline: () => record(oldCommitSha, previous),
        setBaseline,
        registerWorkspaceFile: vi.fn(),
        assertCapacity: async () => undefined,
      },
    );
    expect(readFile).toHaveBeenNthCalledWith(1, repository, pathName, commitSha);
    expect(readFile).toHaveBeenNthCalledWith(2, repository, pathName, oldCommitSha);
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith({
      path: "projects/acme/app/src/index.ts",
      content: next,
    });
    expect(setBaseline).toHaveBeenCalledWith(repository, pathName, record(commitSha, next));
    expect(result.commitSha).toBe(commitSha);
  });

  it("does not advance trusted baseline metadata when the sandbox write fails", async () => {
    const content = "new source";
    const setBaseline = vi.fn();
    const registerWorkspaceFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository, path: pathName, commitSha },
      {
        readFile: async (_repository, path, ref) => source(ref, content, { path }),
        readWorkspaceFile: async () => null,
        writeFile: async () => { throw new Error("sandbox write failed"); },
        getBaseline: () => undefined,
        setBaseline,
        registerWorkspaceFile,
        assertCapacity: async () => undefined,
      },
    )).rejects.toThrow("sandbox write failed");
    expect(setBaseline).not.toHaveBeenCalled();
    expect(registerWorkspaceFile).not.toHaveBeenCalled();
  });

  it("refuses to overwrite local edits relative to the trusted previous baseline", async () => {
    const previous = "old source";
    const readFile = vi.fn(async (_repository: string, path: string, ref: string) =>
      source(ref, ref === oldCommitSha ? previous : "new source", { path }),
    );
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository, path: pathName, commitSha },
      {
        readFile,
        readWorkspaceFile: async () => "locally edited",
        writeFile,
        getBaseline: () => record(oldCommitSha, previous),
        setBaseline: vi.fn(),
        registerWorkspaceFile: vi.fn(),
        assertCapacity: async () => undefined,
      },
    )).rejects.toThrow("local edits");
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("refuses to overwrite an untracked workspace file", async () => {
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository, path: pathName, commitSha },
      {
        readFile: async (_repository, path, ref) => source(ref, "source", { path }),
        readWorkspaceFile: async () => "different local file",
        writeFile,
        getBaseline: () => undefined,
        setBaseline: vi.fn(),
        registerWorkspaceFile: vi.fn(),
        assertCapacity: async () => undefined,
      },
    )).rejects.toThrow("without trusted baseline metadata");
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("rejects tampered trusted baseline metadata or mismatched GitHub source", async () => {
    const content = "source";
    const readFile = vi.fn(async (_repository: string, path: string, ref: string) =>
      source(ref, content, { path }),
    );
    await expect(stageRepositoryFile(
      { repository, path: pathName, commitSha },
      {
        readFile,
        readWorkspaceFile: async () => content,
        writeFile: vi.fn(),
        getBaseline: () => ({ ...record(oldCommitSha, content), sha256: "0".repeat(64) }),
        setBaseline: vi.fn(),
        registerWorkspaceFile: vi.fn(),
        assertCapacity: async () => undefined,
      },
    )).rejects.toThrow("matches trusted session metadata");
    await expect(stageRepositoryFile(
      { repository, path: pathName, commitSha },
      {
        readFile: async () => source("c".repeat(40), content),
        readWorkspaceFile: async () => null,
        writeFile: vi.fn(),
        getBaseline: () => undefined,
        setBaseline: vi.fn(),
        registerWorkspaceFile: vi.fn(),
        assertCapacity: async () => undefined,
      },
    )).rejects.toThrow("immutable commit");
  });

  it("rejects branch names, unsafe paths, and oversized content before writing", async () => {
    const readFile = vi.fn();
    const writeFile = vi.fn();
    const deps = {
      readFile,
      readWorkspaceFile: vi.fn(),
      writeFile,
      getBaseline: () => undefined,
      setBaseline: vi.fn(),
      registerWorkspaceFile: vi.fn(),
      assertCapacity: async () => undefined,
    };
    await expect(stageRepositoryFile(
      { repository, path: pathName, commitSha: "main" },
      deps,
    )).rejects.toThrow("40-character commit SHA");
    await expect(stageRepositoryFile(
      { repository, path: "../secrets", commitSha },
      deps,
    )).rejects.toThrow();
    await expect(stageRepositoryFile(
      { repository, path: "large.txt", commitSha },
      {
        ...deps,
        readFile: async (_repository, path, ref) => source(ref, "x".repeat(100_001), { path }),
      },
    )).rejects.toThrow("100 KB");
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("checks quota for only the working copy before writing", async () => {
    const content = "source";
    const assertCapacity = vi.fn(async () => undefined);
    const writeFile = vi.fn(async () => undefined);
    await stageRepositoryFile(
      { repository, path: "README.md", commitSha },
      {
        readFile: async (_repository, path, ref) => source(ref, content, { path }),
        readWorkspaceFile: async () => null,
        writeFile,
        getBaseline: () => undefined,
        setBaseline: vi.fn(),
        registerWorkspaceFile: vi.fn(),
        assertCapacity,
      },
    );
    expect(assertCapacity).toHaveBeenCalledWith({
      additionalBytes: Buffer.byteLength(content, "utf8"),
      additionalFiles: 1,
    });
    expect(writeFile).toHaveBeenCalledTimes(1);
  });

  it("does not write when aggregate workspace quota rejects the stage", async () => {
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository, path: "README.md", commitSha },
      {
        readFile: async (_repository, path, ref) => source(ref, "source", { path }),
        readWorkspaceFile: async () => null,
        writeFile,
        getBaseline: () => undefined,
        setBaseline: vi.fn(),
        registerWorkspaceFile: vi.fn(),
        assertCapacity: async () => { throw new Error("Workspace storage limit reached"); },
      },
    )).rejects.toThrow("Workspace storage limit");
    expect(writeFile).not.toHaveBeenCalled();
  });
  it("does not write a workspace file when trusted baseline capacity is exhausted", async () => {
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository, path: "README.md", commitSha },
      {
        readFile: async (_repository, path, ref) => source(ref, "source", { path }),
        readWorkspaceFile: async () => null,
        writeFile,
        getBaseline: () => undefined,
        setBaseline: vi.fn(),
        registerWorkspaceFile: vi.fn(),
        assertTrackingCapacity: () => { throw new Error("400-file baseline tracking limit"); },
        assertCapacity: async () => undefined,
      },
    )).rejects.toThrow("400-file baseline tracking limit");
    expect(writeFile).not.toHaveBeenCalled();
  });

});
