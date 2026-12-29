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
  bindCreatedWorkspaceBuildGrant,
  requireBuildAuthorization,
} from "./workspace-authorization.js";

const baseContext = {
  session: { id: "session-1" },
  messages: [{ role: "user", content: "Build me a website" }],
};

describe("Eve workspace build authorization boundary", () => {
  beforeEach(() => {
    state.value = null;
  });

  it("denies file mutation when the current user message is ordinary conversation", () => {
    expect(() => requireBuildAuthorization({
      ...baseContext,
      messages: [{ role: "user", content: "I have an idea for a website" }],
    }, "tenant-1:user-1", "workspace:workspace-1", "modify_workspace_files"))
      .toThrow(/explicit build request/);
    expect(state.value).toBeNull();
  });

  it("does not reuse an old build request when the latest user turn is conversational", () => {
    expect(() => requireBuildAuthorization({
      ...baseContext,
      messages: [
        { role: "user", content: "Build me a website" },
        { role: "assistant", content: "I will build it." },
        { role: "user", content: "What do you think about the design?" },
      ],
    }, "tenant-1:user-1", "workspace:workspace-1", "modify_workspace_files"))
      .toThrow(/explicit build request/);
    expect(state.value).toBeNull();
  });

  it("accepts an explicit build request and stores the grant in session state", () => {
    expect(() => requireBuildAuthorization(
      baseContext,
      "tenant-1:user-1",
      "workspace:workspace-1",
      "modify_workspace_files",
    )).not.toThrow();
    expect(state.value).toMatchObject({
      actorId: "tenant-1:user-1",
      resourceScope: "workspace:workspace-1",
      actions: ["create_workspace_files", "modify_workspace_files"],
    });
  });

  it("allows a narrow continuation for the same actor and workspace", () => {
    requireBuildAuthorization(baseContext, "tenant-1:user-1", "workspace:workspace-1", "modify_workspace_files");
    expect(() => requireBuildAuthorization({
      ...baseContext,
      messages: [{ role: "user", content: "Keep going" }],
    }, "tenant-1:user-1", "workspace:workspace-1", "modify_workspace_files")).not.toThrow();
  });

  it("denies continuation when the authenticated actor changes", () => {
    requireBuildAuthorization(baseContext, "tenant-1:user-1", "workspace:workspace-1", "modify_workspace_files");
    expect(() => requireBuildAuthorization({
      ...baseContext,
      messages: [{ role: "user", content: "Keep going" }],
    }, "tenant-1:user-2", "workspace:workspace-1", "modify_workspace_files"))
      .toThrow(/explicit build request/);
  });

  it("denies continuation when the workspace changes", () => {
    requireBuildAuthorization(baseContext, "tenant-1:user-1", "workspace:workspace-1", "modify_workspace_files");
    expect(() => requireBuildAuthorization({
      ...baseContext,
      messages: [{ role: "user", content: "Keep going" }],
    }, "tenant-1:user-1", "workspace:workspace-2", "modify_workspace_files"))
      .toThrow(/explicit build request/);
  });

  it("rebinds a repository creation grant only for the matching actor", () => {
    requireBuildAuthorization(
      { ...baseContext, messages: [{ role: "user", content: "Create a workspace" }] },
      "tenant-1:user-1",
      "repository:owner/repo",
      "create_workspace_files",
    );
    bindCreatedWorkspaceBuildGrant("owner/repo", "workspace-1", "tenant-1:user-2");
    expect(state.value).toMatchObject({ resourceScope: "repository:owner/repo" });
    bindCreatedWorkspaceBuildGrant("owner/repo", "workspace-1", "tenant-1:user-1");
    expect(state.value).toMatchObject({ resourceScope: "workspace:workspace-1" });
  });
});
