import { describe, expect, it } from "vitest";
import {
  MAX_WORKSPACE_FILE_BYTES,
  validateWorkspaceText,
  workspaceFilePath,
} from "./workspace-path.js";

describe("sandbox workspace path validation", () => {
  it("scopes paths under the canonical repository directory", () => {
    expect(workspaceFilePath("https://github.com/acme/app", "src/index.ts")).toEqual({
      repository: "acme/app",
      path: "projects/acme/app/src/index.ts",
    });
  });

  it.each(["../secrets", "/etc/passwd", "src\\..\\secret", "src//index.ts", "src/./index.ts", ".git/config", ".engineering-director/baseline/README.md"])(
    "rejects unsafe path %s",
    (path) => expect(() => workspaceFilePath("acme/app", path)).toThrow(),
  );

  it("rejects invalid repository targets", () => {
    expect(() => workspaceFilePath("https://evil.example/acme/app", "src/index.ts")).toThrow();
  });
});

describe("sandbox workspace text validation", () => {
  it("accepts UTF-8 text within the configured byte limit", () => {
    expect(validateWorkspaceText("hello")).toBe(5);
    expect(validateWorkspaceText("é")).toBe(2);
  });

  it("rejects NUL-containing content and files larger than 100 KB", () => {
    expect(() => validateWorkspaceText("bad\0text")).toThrow("UTF-8 text");
    expect(() => validateWorkspaceText("a".repeat(MAX_WORKSPACE_FILE_BYTES + 1))).toThrow("100 KB");
  });
});
