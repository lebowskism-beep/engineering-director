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
  completeBuildAuthorization,
  requireBuildAuthorization,
} from "./workspace-authorization.js";

const sessionId = "session-1";
const actorId = "tenant-1:user-1";
const workspace = "workspace:workspace-1";

function authorize(message: string, actor = actorId, scope = workspace, history: string[] = [message]) {
  requireBuildAuthorization(
    sessionId,
    history.map((content) => ({ role: "user", content })),
    actor,
    scope,
    "modify_workspace_files",
  );
}

describe("Eve workspace build authorization boundary", () => {
  beforeEach(() => {
    state.value = null;
  });

  it("denies workspace writes for ordinary conversation", () => {
    expect(() => authorize("I have an idea for a website")).toThrow(/explicit build request/);
    expect(state.value).toBeNull();
  });

  it("does not reuse an old build request after a conversational user turn", () => {
    authorize("Build me a website");
    expect(() => requireBuildAuthorization(
      sessionId,
      [
        { role: "user", content: "Build me a website" },
        { role: "assistant", content: "I will build it." },
        { role: "user", content: "What do you think about the design?" },
      ],
      actorId,
      workspace,
      "modify_workspace_files",
    )).toThrow(/explicit build request/);
  });

  it("accepts an explicit build request and stores an actor- and workspace-scoped grant", () => {
    authorize("Build me a website");
    expect(state.value).toMatchObject({
      actorId,
      resourceScope: workspace,
      actions: ["create_workspace_files", "modify_workspace_files"],
    });
  });

  it("allows a narrow continuation for the same actor and workspace", () => {
    authorize("Build me a website");
    expect(() => authorize("Keep going", actorId, workspace, ["Build me a website", "Keep going"])).not.toThrow();
  });

  it("denies continuation when the authenticated actor changes", () => {
    authorize("Build me a website");
    expect(() => authorize("Keep going", "tenant-1:user-2", workspace, ["Build me a website", "Keep going"])).toThrow(/explicit build request/);
  });

  it("denies continuation when the workspace changes", () => {
    authorize("Build me a website");
    expect(() => authorize("Keep going", actorId, "workspace:workspace-2", ["Build me a website", "Keep going"])).toThrow(/explicit build request/);
  });


  it("revokes the active build grant after verified completion", () => {
    authorize("Build me a website");
    const result = completeBuildAuthorization();
    expect(result).toMatchObject({ status: "revoked" });
    expect(state.value).toBeNull();
    expect(() => authorize("Keep going", actorId, workspace, ["Build me a website", "Keep going"]))
      .toThrow(/explicit build request/);
  });

  it("safely reports completion when no build grant exists", () => {
    expect(completeBuildAuthorization()).toEqual({ status: "no_active_build" });
    expect(state.value).toBeNull();
  });

  it("rebinds a repository creation grant only for the matching actor", () => {
    requireBuildAuthorization(
      sessionId,
      [{ role: "user", content: "Create a workspace" }],
      actorId,
      "repository:owner/repo",
      "create_workspace_files",
    );
    bindCreatedWorkspaceBuildGrant("owner/repo", "workspace-1", "tenant-1:user-2");
    expect(state.value).toMatchObject({ resourceScope: "repository:owner/repo" });
    bindCreatedWorkspaceBuildGrant("owner/repo", "workspace-1", actorId);
    expect(state.value).toMatchObject({ resourceScope: "workspace:workspace-1" });
  });
});
