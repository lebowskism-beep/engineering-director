import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  buildGrantState: { value: null as unknown },
  sandbox: {
    runDurable: vi.fn(),
  },
  environment: { name: "sprites-test-environment" },
  requireWorkspaceCaller: vi.fn(),
  workspaceAccess: { status: "active", role: "member" },
  WorkspaceAccessError: class WorkspaceAccessError extends Error {},
  withAuthenticatedWorkspaceTransaction: vi.fn(
    async (_scope: unknown, work: (client: unknown, access: { status: string; role: string }) => unknown) =>
      work({}, mocks.workspaceAccess),
  ),
}));

vi.mock("eve/context", () => ({
  defineState: (_key: string, initial: () => unknown) => ({
    get: () => mocks.buildGrantState.value ?? initial(),
    update: (updater: (current: unknown) => unknown) => {
      mocks.buildGrantState.value = updater(mocks.buildGrantState.value ?? initial());
    },
  }),
}));
vi.mock("eve/tools", () => ({
  defineTool: (definition: unknown) => definition,
}));
vi.mock("../sandbox.js", () => ({
  environment: mocks.environment,
}));
vi.mock("../../src/auth/tenant-caller.js", () => ({
  requireWorkspaceCaller: mocks.requireWorkspaceCaller,
}));
vi.mock("../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError: mocks.WorkspaceAccessError,
}));

import runCommandTool from "./run_command.js";

type CommandInput = {
  command: string;
  workingDirectory?: string;
};

const definition = runCommandTool as unknown as {
  approval: {
    request(context: { toolInput: unknown }): unknown;
    prompt(context: { input: CommandInput }): string;
  };
  execute(input: CommandInput, context: unknown): Promise<Record<string, unknown>>;
};

function byteStream(value: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(value));
      controller.close();
    },
  });
}

function processResult(stdout = "hello\n", stderr = "") {
  return {
    stdout: byteStream(stdout),
    stderr: byteStream(stderr),
    wait: vi.fn(async () => ({ exitCode: 0 })),
    kill: vi.fn(async () => undefined),
  };
}

function context(messages: Array<{ role: string; content: string }> = [{ role: "user", content: "Build me a website" }]) {
  return {
    callId: "eve-call-command-42",
    session: { id: "eve-session-command-1" },
    messages,
    abortSignal: new AbortController().signal,
    getSandbox: vi.fn(async () => mocks.sandbox),
  };
}

describe("run_command", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ENGINEERING_DIRECTOR_SANDBOX_PROVIDER", "sprites");
    vi.stubEnv("SPRITES_API_TOKEN", "server-side-test-token");
    mocks.sandbox.runDurable.mockResolvedValue(processResult());
    mocks.requireWorkspaceCaller.mockReturnValue({
      tenantId: "10000000-0000-4000-8000-000000000001",
      workspaceId: "20000000-0000-4000-8000-000000000002",
      userSubject: "managed-auth-subject-a",
      tenantRole: "member",
    });
    mocks.buildGrantState.value = null;
    mocks.workspaceAccess.status = "active";
    mocks.workspaceAccess.role = "member";
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("requires per-invocation human approval and explains durable execution controls", () => {
    const input = { command: "npm test", workingDirectory: "/home/sprite/workspace" };
    expect(definition.approval.request({ toolInput: input })).toBe("user-approval");
    expect(definition.approval.prompt({ input })).toContain("Durable invocation ID");
    expect(definition.approval.prompt({ input })).toContain("npm test");
  });

  it("denies execution unless Sprites is explicitly selected and configured", () => {
    vi.stubEnv("ENGINEERING_DIRECTOR_SANDBOX_PROVIDER", "vercel");
    expect(definition.approval.request({ toolInput: { command: "pwd" } }))
      .toMatchObject({ type: "denied" });

    vi.stubEnv("ENGINEERING_DIRECTOR_SANDBOX_PROVIDER", "sprites");
    vi.stubEnv("SPRITES_API_TOKEN", "");
    expect(definition.approval.request({ toolInput: { command: "pwd" } }))
      .toMatchObject({ type: "denied" });
  });

  it("rejects working directories outside the workspace before approval", () => {
    expect(definition.approval.request({
      toolInput: { command: "pwd", workingDirectory: "/etc" },
    })).toMatchObject({ type: "denied" });
  });


  it("blocks shell execution during ordinary conversation before opening a workspace transaction", async () => {
    const ctx = context([{ role: "user", content: "I have an idea for a website" }]);
    await expect(definition.execute({ command: "touch unwanted.txt" }, ctx))
      .rejects.toThrow(/explicit build request/);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
    expect(ctx.getSandbox).not.toHaveBeenCalled();
    expect(mocks.sandbox.runDurable).not.toHaveBeenCalled();
  });

  it("blocks shell execution after a conversational turn interrupts the build task", async () => {
    const ctx = context([
      { role: "user", content: "Build me a website" },
      { role: "assistant", content: "I will build it." },
      { role: "user", content: "What do you think about the design?" },
      { role: "user", content: "Keep going" },
    ]);
    await expect(definition.execute({ command: "touch unwanted.txt" }, ctx))
      .rejects.toThrow(/explicit build request/);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
    expect(ctx.getSandbox).not.toHaveBeenCalled();
  });

  it("blocks viewer-role members using the current database membership before opening the sandbox", async () => {
    mocks.workspaceAccess.role = "viewer";
    const ctx = context();

    await expect(definition.execute({ command: "touch protected.txt" }, ctx))
      .rejects.toThrow("write access");
    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith(
      {
        userSubject: "managed-auth-subject-a",
        tenantId: "10000000-0000-4000-8000-000000000001",
        workspaceId: "20000000-0000-4000-8000-000000000002",
      },
      expect.any(Function),
    );
    expect(ctx.getSandbox).not.toHaveBeenCalled();
    expect(mocks.sandbox.runDurable).not.toHaveBeenCalled();
  });

  it("blocks missing or inactive workspace access before provider access", async () => {
    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValueOnce(
      new mocks.WorkspaceAccessError(),
    );
    const ctx = context();

    await expect(definition.execute({ command: "touch protected.txt" }, ctx))
      .rejects.toThrow("write access");
    expect(ctx.getSandbox).not.toHaveBeenCalled();
    expect(mocks.sandbox.runDurable).not.toHaveBeenCalled();
  });

  it("blocks tenant-membership verification failures before provider access", async () => {
    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValueOnce(
      new Error("The selected tenant membership is no longer active."),
    );
    const ctx = context();

    await expect(definition.execute({ command: "touch protected.txt" }, ctx))
      .rejects.toThrow("selected tenant membership");
    expect(ctx.getSandbox).not.toHaveBeenCalled();
    expect(mocks.sandbox.runDurable).not.toHaveBeenCalled();
  });

  it("uses Eve call identity for durable execution and returns bounded process output", async () => {
    const ctx = context();
    const result = await definition.execute({
      command: "npm test",
      workingDirectory: "/home/sprite/workspace/project",
    }, ctx);

    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith(
      {
        userSubject: "managed-auth-subject-a",
        tenantId: "10000000-0000-4000-8000-000000000001",
        workspaceId: "20000000-0000-4000-8000-000000000002",
      },
      expect.any(Function),
    );
    expect(mocks.sandbox.runDurable).toHaveBeenCalledWith({
      callId: "eve-call-command-42",
      command: "npm test",
      workingDirectory: "/home/sprite/workspace/project",
      signal: ctx.abortSignal,
    });
    expect(result).toMatchObject({
      status: "completed",
      exitCode: 0,
      stdout: "hello\n",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
    });
  });

  it("rejects a sandbox without the durable command extension", async () => {
    const ctx = {
      ...context(),
      getSandbox: vi.fn(async () => ({})),
    };
    await expect(definition.execute({ command: "pwd" }, ctx))
      .rejects.toThrow("does not expose the durable Sprites command extension");
  });

  it("reports non-zero process exit codes without converting them to success", async () => {
    mocks.sandbox.runDurable.mockResolvedValueOnce({
      ...processResult("failure\n"),
      wait: vi.fn(async () => ({ exitCode: 7 })),
    });
    const result = await definition.execute({ command: "false" }, context());
    expect(result).toMatchObject({ status: "completed", exitCode: 7, stdout: "failure\n" });
  });
});
