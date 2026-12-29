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
  ] as const)("routes explicit request to build: %s", (message, deliverable) => {
    expect(classifyTaskIntent(message)).toMatchObject({
      mode: "build", deliverable, explicitBuildRequest: true, confidence: "high",
    });
  });

  it.each([
    "I have an idea for a website.",
    "What if we made an app that did this?",
    "That would be a useful tool.",
    "I was thinking about building a website.",
    "We could create software for that someday.",
    "Let's talk about a mobile app concept.",
    "I like the idea of making a web application.",
    "How do I build a website?",
    "What would it take to create a mobile app?",
    "Should I write software for this?",
    "Can you explain how web applications work?",
  ])("does not authorize a build from conversation or explanation: %s", (message) => {
    expect(classifyTaskIntent(message)).toMatchObject({
      mode: expect.not.stringMatching(/^build$/),
      explicitBuildRequest: false,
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
