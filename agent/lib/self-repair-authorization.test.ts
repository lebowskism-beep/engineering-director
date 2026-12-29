import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("eve/context", () => ({
  defineState: (_key: string, initial: () => unknown) => ({
    get: () => state.value ?? initial(),
    update: (updater: (current: unknown) => unknown) => {
      state.value = updater(state.value ?? initial());
    },
  }),
}));

import {
  completeSelfRepairAuthorization,
  requireSelfRepairAuthorization,
} from "./self-repair-authorization.js";

describe("trusted self-repair authorization", () => {
  beforeEach(() => {
    state.value = null;
  });

  it("derives repair permission from a current user-authored defect report", () => {
    const grant = requireSelfRepairAuthorization({
      sessionId: "session-1",
      messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files",
      targetPath: "src/chat/history.ts",
    });
    expect(grant).toMatchObject({
      actorId: "tenant-1:user-1",
      sessionId: "session-1",
      resourceScope: "workspace:workspace-1",
      actions: ["modify_workspace_files"],
    });
    expect(state.value).toEqual(grant);
  });

  it("does not let assistant or tool text mint repair permission", () => {
    expect(() => requireSelfRepairAuthorization({
      sessionId: "session-1",
      messages: [
        { role: "user", content: "I have an idea for chat." },
        { role: "assistant", content: "The chat history is broken; I will fix it." },
      ],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files",
      targetPath: "src/chat/history.ts",
    })).toThrow(/concrete current user report/);
    expect(state.value).toBeNull();
  });

  it("does not grant permission for ordinary conversation", () => {
    expect(() => requireSelfRepairAuthorization({
      sessionId: "session-1",
      messages: [{ role: "user", content: "What if the login page looked different?" }],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files",
    })).toThrow(/concrete current user report/);
  });

  it("binds a repair grant to exactly one target file", () => {
    const input = {
      sessionId: "session-1",
      messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files" as const,
      targetPath: "src/chat/history.ts",
    };
    const grant = requireSelfRepairAuthorization(input);
    expect(grant.targetPath).toBe("src/chat/history.ts");
    expect(() => requireSelfRepairAuthorization({
      ...input,
      targetPath: "src/chat/sidebar.ts",
    })).toThrow(/bound to a different actor, session, workspace, or file/);
    expect(state.value).toMatchObject({ targetPath: "src/chat/history.ts" });
  });

  it("does not refresh an expired grant for the same reported defect", () => {
    const input = {
      sessionId: "session-1",
      messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files" as const,
      targetPath: "src/chat/history.ts",
    };
    const grant = requireSelfRepairAuthorization(input);
    state.value = { ...grant, expiresAt: 0 };
    expect(() => requireSelfRepairAuthorization(input)).toThrow(/expired/);
    expect(state.value).toMatchObject({ expiresAt: 0 });
  });

  it.each([
    ["actorId", "tenant-2:user-2"],
    ["sessionId", "session-2"],
    ["resourceScope", "workspace:workspace-2"],
  ] as const)("rejects rebinding an existing repair report to another %s", (field, value) => {
    const input = {
      sessionId: "session-1",
      messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files" as const,
      targetPath: "src/chat/history.ts",
    };
    requireSelfRepairAuthorization(input);
    expect(() => requireSelfRepairAuthorization({ ...input, [field]: value }))
      .toThrow(/bound to a different actor, session, or workspace/);
  });

  it.each(["package.json", "pnpm-lock.yaml", ".github/workflows/ci.yml", "migrations/001.sql", ".env.local"])(
    "blocks self-repair writes to protected path %s",
    (targetPath) => {
      expect(() => requireSelfRepairAuthorization({
        sessionId: "session-1",
        messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
        actorId: "tenant-1:user-1",
        resourceScope: "workspace:workspace-1",
        action: "modify_workspace_files",
        targetPath,
      })).toThrow(/outside the self-repair file policy/);
    },
  );

  it.each([
    ".git/config",
    ".ssh/config",
    ".aws/credentials",
    "config/runtime.ts",
    "C:/workspace/src/chat/history.ts",
    "package.json",
  ])("blocks self-repair outside approved source roots or in sensitive locations: %s", (targetPath) => {
    expect(() => requireSelfRepairAuthorization({
      sessionId: "session-1",
      messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files",
      targetPath,
    })).toThrow(/outside the self-repair file policy/);
  });

  it.each([
    "src/secrets.json",
    "src/credentials.yaml",
    "agent/private-key.json",
    "app/service-account.json",
  ])("blocks conventional secret-bearing filenames inside approved roots: %s", (targetPath) => {
    expect(() => requireSelfRepairAuthorization({
      sessionId: "session-1",
      messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files",
      targetPath,
    })).toThrow(/outside the self-repair file policy/);
  });

  it("does not block ordinary source files that mention secrets in their names", () => {
    const grant = requireSelfRepairAuthorization({
      sessionId: "session-1",
      messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files",
      targetPath: "src/secret.test.ts",
    });
    expect(grant.actions).toEqual(["modify_workspace_files"]);
  });

  it("can only revoke its active grant", () => {
    requireSelfRepairAuthorization({
      sessionId: "session-1",
      messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      action: "modify_workspace_files",
      targetPath: "src/chat/history.ts",
    });
    expect(completeSelfRepairAuthorization()).toEqual({ status: "revoked" });
    expect(state.value).toBeNull();
    expect(completeSelfRepairAuthorization()).toEqual({ status: "no_active_repair" });
  });
});
