import { describe, expect, it, vi } from "vitest";
import { stageRepositoryFile } from "./stage-repository-file.js";

const commitSha = "a".repeat(40);

describe("stageRepositoryFile", () => {
  it("fetches a file at an immutable commit and writes it into the scoped workspace", async () => {
    const readFile = vi.fn(async () => ({ content: "export const answer = 42;\n" }));
    const writeFile = vi.fn(async () => undefined);

    const result = await stageRepositoryFile(
      { repository: "acme/app", path: "src/index.ts", commitSha },
      { readFile, writeFile },
    );

    expect(readFile).toHaveBeenCalledWith("acme/app", "src/index.ts", commitSha);
    expect(writeFile).toHaveBeenCalledWith({
      path: "projects/acme/app/src/index.ts",
      content: "export const answer = 42;\n",
    });
    expect(result).toMatchObject({
      repository: "acme/app",
      commitSha,
      staged: true,
      sizeBytes: 26,
    });
  });

  it("rejects branch names and abbreviated commit hashes before fetching", async () => {
    const readFile = vi.fn();
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "README.md", commitSha: "main" },
      { readFile, writeFile },
    )).rejects.toThrow("40-character commit SHA");
    expect(readFile).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("rejects unsafe paths before fetching", async () => {
    const readFile = vi.fn();
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "../secrets", commitSha },
      { readFile, writeFile },
    )).rejects.toThrow();
    expect(readFile).not.toHaveBeenCalled();
  });

  it("rejects oversized content and does not write it", async () => {
    const readFile = vi.fn(async () => ({ content: "x".repeat(100_001) }));
    const writeFile = vi.fn();
    await expect(stageRepositoryFile(
      { repository: "acme/app", path: "large.txt", commitSha },
      { readFile, writeFile },
    )).rejects.toThrow("100 KB");
    expect(writeFile).not.toHaveBeenCalled();
  });
});
