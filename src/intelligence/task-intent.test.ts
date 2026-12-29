import { describe, expect, it } from "vitest";
import { classifyTaskIntent } from "./task-intent.js";

describe("conservative task intent routing", () => {
  it.each([
    ["Build me a complete website for my bakery.", "website"],
    ["Write software that tracks inventory.", "software"],
    ["Create an Android mobile app for field reports.", "mobile_app"],
    ["Develop a web application for booking appointments.", "web_application"],
    ["Create a reusable TypeScript SDK.", "library"],
    ["Can you build a website for my bakery?", "website"],
    ["Let's build a mobile app.", "mobile_app"],
    ["I want you to create software for inventory.", "software"],
    ["I'd like you to build a website.", "website"],
    ["I would like you to create a web application.", "web_application"],
    ["Go ahead and build the site.", "website"],
    ["Let's turn that idea into a working app.", "software"],
  ] as const)("routes explicit request to build: %s", (message, deliverable) => {
    expect(classifyTaskIntent(message)).toMatchObject({
      mode: "build", deliverable, explicitBuildRequest: true, confidence: "high",
    });
  });

  it.each([
    ["I have an idea for a website.", "conversation"],
    ["What if we made an app that did this?", "answer"],
    ["That would be a useful tool.", "conversation"],
    ["I was thinking about building a website.", "conversation"],
    ["We could create software for that someday.", "conversation"],
    ["Let's talk about a mobile app concept.", "conversation"],
    ["I like the idea of making a web application.", "conversation"],
    ["How do I build a website?", "answer"],
    ["What would it take to create a mobile app?", "answer"],
    ["Should I write software for this?", "answer"],
    ["Can you explain how web applications work?", "answer"],
  ] as const)("does not authorize a build from conversation or explanation: %s", (message, mode) => {
    expect(classifyTaskIntent(message)).toMatchObject({
      mode, explicitBuildRequest: false,
    });
  });


  it.each([
    "Write me an email to the landlord.",
    "Create a plan for next week.",
    "Build this.",
    "Can you build it?",
    "Let's turn this into a better process.",
  ])("does not authorize a software build without a named software deliverable: %s", (message) => {
    expect(classifyTaskIntent(message)).toMatchObject({
      mode: "conversation",
      deliverable: null,
      explicitBuildRequest: false,
    });
  });

  it("recognizes a direct request for an app even when phrased as make", () => {
    expect(classifyTaskIntent("Please make me an app for tracking garden growth.")).toMatchObject({
      mode: "build",
      deliverable: "software",
      explicitBuildRequest: true,
    });
  });

  it("does not promote a bare build verb without a directive", () => {
    expect(classifyTaskIntent("Maybe we should build this later.")).toMatchObject({
      mode: "conversation", explicitBuildRequest: false,
    });
  });

  it("does not mistake a mentioned website for a deliverable", () => {
    expect(classifyTaskIntent("I have an idea for a website.")).toMatchObject({
      deliverable: null, explicitBuildRequest: false,
    });
  });
});
