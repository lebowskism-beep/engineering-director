import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  sandbox: {
    mkDir: vi.fn(async () => undefined),
    writeFiles: vi.fn(async () => undefined),
    readFileToBuffer: vi.fn(async () => Buffer.from("test")),
    runCommand: vi.fn(async () => ({
      exitCode: 0,
      stdout: async () => "",
      stderr: async () => "",
    })),
    snapshot: vi.fn(async () => ({ snapshotId: "snapshot-123" })),
    stop: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  },
}));

vi.mock("@vercel/sandbox", () => ({
  Sandbox: { create: mocks.create },
}));

import {
  getExecutionProvider,
  getHobbyExecutionProvider,
  isVercelHobbySandboxEnabled,
  isVercelExecutionProviderEnabled,
  vercelExecutionProvider,
} from "./execution-provider.js";

const options = {
  persistent: false as const,
  networkPolicy: "deny-all" as const,
  timeout: 60_000,
  resources: { vcpus: 1 as const },
};

describe("execution provider boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.create.mockResolvedValue(mocks.sandbox);
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("ENGINEERING_DIRECTOR_EXECUTION_PROVIDER", "vercel");
  });

  it("creates a disposable sandbox through the provider adapter", async () => {
    const sandbox = await vercelExecutionProvider.create(options);
    expect(mocks.create).toHaveBeenCalledWith(options);
    await sandbox.writeFiles([{ path: "/project/a.txt", content: Buffer.from("a") }]);
    await sandbox.runCommand({
      cmd: "node",
      args: ["--version"],
      cwd: "/project",
      timeoutMs: 5_000,
    });
    await sandbox.delete();
    expect(mocks.sandbox.writeFiles).toHaveBeenCalledOnce();
    expect(mocks.sandbox.runCommand).toHaveBeenCalledOnce();
    expect(mocks.sandbox.delete).toHaveBeenCalledOnce();
  });

  it("creates a sandbox from an opaque provider snapshot identifier", async () => {
    const sandbox = await vercelExecutionProvider.createFromSnapshot("snapshot-123", options);
    expect(mocks.create).toHaveBeenCalledWith({
      ...options,
      source: { type: "snapshot", snapshotId: "snapshot-123" },
    });
    expect(await sandbox.readFileToBuffer({ path: "/project/a.txt" })).toEqual(Buffer.from("test"));
  });

  it("rejects invalid snapshot identifiers before contacting the provider", async () => {
    await expect(vercelExecutionProvider.createFromSnapshot("", options)).rejects.toThrow("snapshot identifier is invalid");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("disables metered disposable execution unless explicitly selected", () => {
    vi.stubEnv("ENGINEERING_DIRECTOR_EXECUTION_PROVIDER", "");
    expect(isVercelExecutionProviderEnabled()).toBe(false);
    expect(() => getExecutionProvider()).toThrow(/disabled by default/);
  });

  it("selects the explicitly configured provider only in the hosted runtime", () => {
    expect(isVercelExecutionProviderEnabled()).toBe(true);
    expect(getExecutionProvider().id).toBe("vercel-sandbox");
    vi.stubEnv("VERCEL", "");
    expect(() => getExecutionProvider()).toThrow("only in the configured hosted runtime");
  });


  it("keeps hosted Hobby sandbox execution disabled even when the legacy flag is set", () => {
    vi.stubEnv("ENGINEERING_DIRECTOR_HOBBY_SANDBOX", "1");
    expect(isVercelHobbySandboxEnabled()).toBe(false);
    expect(() => getHobbyExecutionProvider()).toThrow(/paired local-worker runtime/);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("does not enable hosted Bob execution when the legacy flag is absent", () => {
    vi.stubEnv("ENGINEERING_DIRECTOR_HOBBY_SANDBOX", "");
    expect(isVercelHobbySandboxEnabled()).toBe(false);
    expect(() => getHobbyExecutionProvider()).toThrow(/zero-spend policy/);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("fails closed for an uninstalled provider instead of silently falling back", () => {
    vi.stubEnv("ENGINEERING_DIRECTOR_EXECUTION_PROVIDER", "containerd");
    expect(() => getExecutionProvider()).toThrow('Execution provider "containerd" is not installed');
  });
});
