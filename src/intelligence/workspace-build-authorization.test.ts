import { describe, expect, it } from "vitest";
import {
  resolveWorkspaceBuildAuthorization,
  type WorkspaceBuildGrant,
} from "./workspace-build-authorization.js";

const existingGrant: WorkspaceBuildGrant = {
  taskId: "existing-task",
  actorId: "tenant-1:user-1",
  actions: ["create_workspace_files", "modify_workspace_files"],
  resourceScope: "workspace:workspace-1",
  expiresAt: 20_000,
  requestSummary: "Build a website for my project",
};

function resolve(message: string, overrides: Partial<Parameters<typeof resolveWorkspaceBuildAuthorization>[0]> = {}) {
  return resolveWorkspaceBuildAuthorization({
    message,
    sessionId: "session-1",
    actorId: "tenant-1:user-1",
    resourceScope: "workspace:workspace-1",
    action: "modify_workspace_files",
    now: 10_000,
    ...overrides,
  });
}

describe("workspace build authorization", () => {
  it.each([
    "I have an idea for a website",
    "What if we made an app?",
    "How would I build this?",
    "Let's talk about building a website",
    "That would make a useful program",
    "Can we discuss the software architecture?",
    "Build a website, just kidding",
    "Build a website, I am just curious",
    "Build a website, not yet",
    "Let's build this",
    "Build this.",
  ])("does not authorize workspace mutation from conversation: %s", (message) => {
    expect(resolve(message).allowed).toBe(false);
    expect(resolve(message).grant).toBeNull();
  });

  it.each([
    "Build me a website",
    "Create the mobile app",
    "Can you write this software?",
  ])("authorizes the scoped workspace for an explicit build request: %s", (message) => {
    const result = resolve(message);
    expect(result.allowed).toBe(true);
    expect(result.grant).toMatchObject({
      resourceScope: "workspace:workspace-1",
      actions: ["create_workspace_files", "modify_workspace_files"],
      expiresAt: 10_000 + 2 * 60 * 60 * 1_000,
    });
  });


  it("accepts an explicit build go-ahead when the immediately preceding user turn names one clear deliverable", () => {
    const result = resolve("Let's build this", {
      userMessageHistory: ["I have an idea for a website", "Let's build this"],
    });
    expect(result.allowed).toBe(true);
    expect(result.grant?.requestSummary).toBe("Let's build this");
  });


  it.each([
    "Can you build this?",
    "Please build it.",
    "I want you to build this.",
  ])("accepts a clear contextual build request: %s", (message) => {
    const result = resolve(message, {
      userMessageHistory: ["I have an idea for a website", message],
    });
    expect(result.allowed).toBe(true);
  });

  it.each([
    "Build a website, but don't start yet.",
    "Build me an app, but not now.",
    "Build the website, hold off for now.",
  ])("honors an explicit cancellation or deferral: %s", (message) => {
    expect(resolve(message).allowed).toBe(false);
  });

  it("does not resolve a build go-ahead through an intervening conversational turn", () => {
    const result = resolve("Let's build this", {
      userMessageHistory: [
        "I have an idea for a website",
        "What do you think about the color scheme?",
        "Let's build this",
      ],
    });
    expect(result.allowed).toBe(false);
  });

  it("does not resolve a pronoun build request when the preceding turn names multiple deliverables", () => {
    const result = resolve("Let's build this", {
      userMessageHistory: ["I need a website and a mobile app", "Let's build this"],
    });
    expect(result.allowed).toBe(false);
  });

  it("allows a narrow continuation only while the matching task grant remains active", () => {
    expect(resolve("Keep going", { existingGrant, userMessageHistory: [existingGrant.requestSummary, "Keep going"] }).allowed).toBe(true);
    expect(resolve("Continue building", { existingGrant, userMessageHistory: [existingGrant.requestSummary, "Continue building"] }).allowed).toBe(true);
    expect(resolve("Keep going", { userMessageHistory: ["Keep going"] }).allowed).toBe(false);
  });

  it("does not reuse a grant for another workspace", () => {
    const result = resolve("Keep going", {
      existingGrant: { ...existingGrant, resourceScope: "workspace:other" },
      userMessageHistory: [existingGrant.requestSummary, "Keep going"],
    });
    expect(result.allowed).toBe(false);
    expect(result.grant).toBeNull();
  });

  it("does not reuse a grant from a different authenticated actor", () => {
    const result = resolve("Keep going", { existingGrant, actorId: "tenant-1:user-2", userMessageHistory: [existingGrant.requestSummary, "Keep going"] });
    expect(result.allowed).toBe(false);
    expect(result.grant).toBeNull();
  });

  it("does not reuse an expired grant", () => {
    const result = resolve("Keep going", {
      existingGrant: { ...existingGrant, expiresAt: 10_000 },
      userMessageHistory: [existingGrant.requestSummary, "Keep going"],
    });
    expect(result.allowed).toBe(false);
    expect(result.grant).toBeNull();
  });


  it("does not resume a task after an intervening conversational user turn", () => {
    const result = resolve("Keep going", {
      existingGrant,
      userMessageHistory: [
        existingGrant.requestSummary,
        "What do you think about the design?",
        "Keep going",
      ],
    });
    expect(result.allowed).toBe(false);
    expect(result.grant).toBeNull();
  });

  it("fails closed when the original task request is no longer in conversation history", () => {
    const result = resolve("Keep going", {
      existingGrant,
      userMessageHistory: ["Keep going"],
    });
    expect(result.allowed).toBe(false);
  });

  it("creates a new task identity for a new explicit build request", () => {
    const result = resolve("Build a mobile app");
    expect(result.allowed).toBe(true);
    expect(result.grant?.taskId).not.toBe(existingGrant.taskId);
    expect(result.grant?.requestSummary).toBe("Build a mobile app");
  });


  it("assigns a new task identity when the same request is made in a later user turn", () => {
    const first = resolve("Build me a website", {
      userMessageHistory: ["Build me a website"],
    });
    const second = resolve("Build me a website", {
      userMessageHistory: ["Build me a website", "The first site is complete", "Build me a website"],
    });
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(second.grant?.taskId).not.toBe(first.grant?.taskId);
  });

  it("does not authorize actions outside the build grant", () => {
    const result = resolve("Build me a website", { action: "publish_branch" });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("separate_approval_required");
  });
});
