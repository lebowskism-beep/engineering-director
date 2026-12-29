import { describe, expect, it } from "vitest";
import { classifyTaskIntent } from "./task-intent.js";

describe("task intent routing", () => {
  it.each([
    ["Build me a complete website for my bakery.", "build", "website"],
    ["Write software that tracks inventory.", "build", "software"],
    ["Create an Android mobile app for field reports.", "build", "mobile_app"],
    ["Develop a web application for booking appointments.", "build", "web_application"],
    ["Create a reusable TypeScript SDK.", "build", "library"],
  ] as const)("routes explicit deliverable request: %s", (message, mode, deliverable) => {
    expect(classifyTaskIntent(message)).toMatchObject({
      mode, deliverable, explicitBuildRequest: true, confidence: "high",
    });
  });

  it.each([
    "How do I build a website?",
    "What would it take to create a mobile app?",
    "Should I write software for this?",
    "Can you explain how web applications work?",
  ])("does not turn an explanation request into a build: %s", (message) => {
    expect(classifyTaskIntent(message)).toMatchObject({
      mode: "answer", deliverable: null, explicitBuildRequest: false,
    });
  });

  it("does not start building during ordinary conversation", () => {
    expect(classifyTaskIntent("I have an idea for a website, let's talk through it.")).toMatchObject({
      mode: "conversation", explicitBuildRequest: false,
    });
  });

  it("routes non-build actions separately", () => {
    expect(classifyTaskIntent("Deploy the approved preview.")).toMatchObject({
      mode: "action", explicitBuildRequest: false,
    });
  });

  it("marks underspecified build requests without inventing an artifact type", () => {
    expect(classifyTaskIntent("Build this for me.")).toMatchObject({
      mode: "build", deliverable: "unknown", confidence: "medium",
    });
  });
});
