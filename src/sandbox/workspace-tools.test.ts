import { describe, expect, it, vi } from "vitest";

vi.mock("../../agent/lib/workspace-baselines.js", () => ({
  isWorkspaceFileRegistered: () => false,
  registerWorkspaceFile: () => undefined,
}));

vi.mock("../../agent/lib/workspace-revisions.js", () => ({
  beginWorkspaceMutation: () => () => undefined,
}));

vi.mock("../../agent/lib/workspace-operation.js", () => ({
  requireCallerWorkspaceRepository: async () => undefined,
  beginWorkspaceOperation: async () => ({
    status: "claimed",
    operationId: "70000000-0000-4000-8000-000000000007",
    renewBeforeWrite: async () => undefined,
    complete: async () => undefined,
    fail: async () => undefined,
  }),
}));

import readWorkspaceFile from "../../agent/tools/read_workspace_file.js";
import writeWorkspaceFile from "../../agent/tools/write_workspace_file.js";

describe("sandbox workspace tools", () => {
  it("writes only the validated repository-scoped path after checking workspace capacity", async () => {
    const writeTextFile = vi.fn(async () => undefined);
    const readTextFile = vi.fn(async () => null);
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "0\tprojects/acme/app\n0\n", stderr: "" }));
    const ctx = { getSandbox: async () => ({ writeTextFile, readTextFile, run }) } as never;
    const result = await writeWorkspaceFile.execute(
      { repository: "acme/app", path: "src/index.ts", content: "export {};" },
      ctx,
    );

    expect(run).toHaveBeenCalled();
    expect(writeTextFile).toHaveBeenCalledWith({
      path: "projects/acme/app/src/index.ts",
      content: "export {};",
    });
    expect(result).toMatchObject({ repository: "acme/app", written: true, sizeBytes: 10 });
  });

  it("rejects a write when the aggregate workspace quota would be exceeded", async () => {
    const writeTextFile = vi.fn();
    const readTextFile = vi.fn(async () => null);
    const run = vi.fn(async () => ({
      exitCode: 0,
      stdout: "20000000\tprojects/acme/app\n1\n",
      stderr: "",
    }));
    const ctx = { getSandbox: async () => ({ writeTextFile, readTextFile, run }) } as never;

    await expect(writeWorkspaceFile.execute(
      { repository: "acme/app", path: "src/index.ts", content: "x" },
      ctx,
    )).rejects.toThrow("20 MB");
    expect(writeTextFile).not.toHaveBeenCalled();
  });

  it("rejects unsafe paths before opening the sandbox", async () => {
    const getSandbox = vi.fn();
    const ctx = { getSandbox } as never;
    await expect(writeWorkspaceFile.execute(
      { repository: "acme/app", path: "../outside.txt", content: "x" },
      ctx,
    )).rejects.toThrow();
    expect(getSandbox).not.toHaveBeenCalled();
  });

  it("reads only the validated repository-scoped path", async () => {
    const readTextFile = vi.fn(async () => "hello");
    const ctx = { getSandbox: async () => ({ readTextFile }) } as never;
    const result = await readWorkspaceFile.execute(
      { repository: "acme/app", path: "README.md" },
      ctx,
    );

    expect(readTextFile).toHaveBeenCalledWith({ path: "projects/acme/app/README.md" });
    expect(result).toMatchObject({ repository: "acme/app", content: "hello", sizeBytes: 5 });
  });

  it("rejects missing workspace files", async () => {
    const ctx = { getSandbox: async () => ({ readTextFile: async () => null }) } as never;
    await expect(readWorkspaceFile.execute(
      { repository: "acme/app", path: "missing.txt" },
      ctx,
    )).rejects.toThrow("not found");
  });
});
