import { describe, expect, it, vi } from "vitest";
vi.mock("../../agent/lib/workspace-operation.js", () => ({
  requireCallerWorkspaceRepository: vi.fn(async () => undefined),
}));

import validateWorkspaceFile from "../../agent/tools/validate_workspace_file.js";

describe("validate_workspace_file tool", () => {
  it("validates only the requested repository-scoped workspace file", async () => {
    const readTextFile = vi.fn(async () => "export const value = 1;");
    const ctx = { getSandbox: async () => ({ readTextFile }) } as never;
    const result = await validateWorkspaceFile.execute(
      { repository: "acme/app", path: "src/index.ts" },
      ctx,
    );
    expect(readTextFile).toHaveBeenCalledWith({
      path: "projects/acme/app/src/index.ts",
    });
    expect(result).toMatchObject({
      repository: "acme/app",
      kind: "typescript",
      status: "passed",
    });
  });

  it("fails when the workspace file is missing", async () => {
    const ctx = { getSandbox: async () => ({ readTextFile: async () => null }) } as never;
    await expect(validateWorkspaceFile.execute(
      { repository: "acme/app", path: "missing.ts" },
      ctx,
    )).rejects.toThrow("Stage it before validation");
  });

  it("rejects unsafe paths before opening the sandbox", async () => {
    const getSandbox = vi.fn();
    const ctx = { getSandbox } as never;
    await expect(validateWorkspaceFile.execute(
      { repository: "acme/app", path: "../escape.ts" },
      ctx,
    )).rejects.toThrow();
    expect(getSandbox).not.toHaveBeenCalled();
  });
});
