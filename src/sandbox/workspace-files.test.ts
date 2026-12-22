import { describe, expect, it } from "vitest";
import {
  hasWorkspaceFile,
  listWorkspaceFiles,
  workspaceFileKey,
  type WorkspaceFileRecord,
} from "./workspace-files.js";

describe("workspace file registry helpers", () => {
  it("creates unambiguous keys for repository/path pairs", () => {
    expect(workspaceFileKey("acme/app", "src/index.ts")).toBe(
      JSON.stringify(["acme/app", "src/index.ts"]),
    );
    expect(workspaceFileKey("acme/app", "src/index.ts")).not.toBe(
      workspaceFileKey("acme", "app/src/index.ts"),
    );
  });

  it("lists only the requested repository's paths in deterministic order", () => {
    const records: Record<string, WorkspaceFileRecord> = {
      a: { repository: "acme/app", path: "z.ts" },
      b: { repository: "acme/app", path: "src/a.ts" },
      c: { repository: "other/project", path: "README.md" },
    };
    expect(listWorkspaceFiles(records, "acme/app")).toEqual(["src/a.ts", "z.ts"]);
  });

  it("checks membership using the exact repository/path pair", () => {
    const records = {
      [workspaceFileKey("acme/app", "README.md")]: {
        repository: "acme/app",
        path: "README.md",
      },
    };
    expect(hasWorkspaceFile(records, "acme/app", "README.md")).toBe(true);
    expect(hasWorkspaceFile(records, "other/project", "README.md")).toBe(false);
    expect(hasWorkspaceFile(records, "acme/app", "src/README.md")).toBe(false);
  });
});
