import { describe, expect, it } from "vitest";
import { validateWorkspaceProvenance } from "./workspace-provenance.js";

const repository = "example-owner/example-repo";
const commitSha = "a".repeat(40);
const otherCommit = "b".repeat(40);

describe("validateWorkspaceProvenance", () => {
  it("accepts existing files from one commit and newly created files", () => {
    expect(validateWorkspaceProvenance(repository, commitSha, [
      {
        repository,
        path: "package.json",
        hasBaseline: true,
        baselineCommitSha: commitSha,
      },
      {
        repository,
        path: "src/new-file.js",
        hasBaseline: false,
      },
    ])).toBeUndefined();
  });

  it("rejects files staged from different immutable commits", () => {
    expect(validateWorkspaceProvenance(repository, commitSha, [
      {
        repository,
        path: "package.json",
        hasBaseline: true,
        baselineCommitSha: commitSha,
      },
      {
        repository,
        path: "src/old-file.js",
        hasBaseline: true,
        baselineCommitSha: otherCommit,
      },
    ])).toContain("different immutable commits");
  });

  it("rejects missing baseline metadata for an existing file", () => {
    expect(validateWorkspaceProvenance(repository, commitSha, [
      {
        repository,
        path: "src/file.js",
        hasBaseline: true,
      },
    ])).toContain("missing valid trusted baseline");
  });

  it("rejects inconsistent repository identities and duplicate paths", () => {
    expect(validateWorkspaceProvenance(repository, commitSha, [
      {
        repository: "other-owner/other-repo",
        path: "src/file.js",
        hasBaseline: false,
      },
    ])).toContain("inconsistent repository");

    expect(validateWorkspaceProvenance(repository, commitSha, [
      { repository, path: "src/file.js", hasBaseline: false },
      { repository, path: "src/file.js", hasBaseline: false },
    ])).toContain("inconsistent repository");
  });

  it("rejects invalid commit SHA input and invalid baseline hashes", () => {
    expect(validateWorkspaceProvenance(repository, "not-a-sha", [])).toContain("invalid");
    expect(validateWorkspaceProvenance(repository, commitSha, [
      {
        repository,
        path: "src/file.js",
        hasBaseline: true,
        baselineCommitSha: "bad",
      },
    ])).toContain("missing valid trusted baseline");
  });
});
