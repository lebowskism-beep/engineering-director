import { describe, expect, it } from "vitest";
import {
  MAX_SCREENSHOT_COUNT,
  MAX_SCREENSHOT_BYTES,
  MAX_SCREENSHOT_TOTAL_BYTES,
  buildScreenshotAnalysisPrompt,
  buildScreenshotEvidenceMessage,
  hasLocalVisionCapability,
  validateScreenshotImages,
  ScreenshotInputError,
} from "./screenshot-input.js";

const png = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x00,
]);

describe("screenshot input validation", () => {
  it("accepts a PNG with a matching file signature", () => {
    expect(validateScreenshotImages([{ mimeType: "image/png", bytes: png }])).toEqual([
      { mimeType: "image/png", bytes: png },
    ]);
  });

  it("rejects an empty attachment list", () => {
    expect(() => validateScreenshotImages([])).toThrowError(ScreenshotInputError);
  });

  it("bounds the number of attachments", () => {
    const images = Array.from({ length: MAX_SCREENSHOT_COUNT + 1 }, () => ({
      mimeType: "image/png",
      bytes: png,
    }));
    expect(() => validateScreenshotImages(images)).toThrow(/no more than/);
  });

  it("rejects a screenshot that exceeds the per-image byte limit", () => {
    const bytes = new Uint8Array(MAX_SCREENSHOT_BYTES + 1);
    bytes.set(png);
    expect(() => validateScreenshotImages([{ mimeType: "image/png", bytes }]))
      .toThrow(/2 MB or smaller/);
  });

  it("rejects combined image bytes above the aggregate limit", () => {
    const makePng = (size: number) => {
      const bytes = new Uint8Array(size);
      bytes.set(png);
      return bytes;
    };
    const imageBytes = Math.floor(MAX_SCREENSHOT_TOTAL_BYTES / 2) + 1;
    expect(() => validateScreenshotImages([
      { mimeType: "image/png", bytes: makePng(imageBytes) },
      { mimeType: "image/png", bytes: makePng(imageBytes) },
    ])).toThrow(/2.8 MB or less/);
  });

  it("rejects unsupported MIME types", () => {
    expect(() => validateScreenshotImages([{
      mimeType: "image/svg+xml",
      bytes: png,
    }])).toThrow(/PNG, JPEG, or WebP/);
  });

  it("rejects a MIME type that does not match the file signature", () => {
    expect(() => validateScreenshotImages([{
      mimeType: "image/jpeg",
      bytes: png,
    }])).toThrow(/does not match/);
  });



  it("requires both vision and tool capabilities for local screenshot analysis", () => {
    expect(hasLocalVisionCapability(["tools", "vision"])).toBe(true);
    expect(hasLocalVisionCapability(["tools"])).toBe(false);
    expect(hasLocalVisionCapability(["vision"])).toBe(false);
  });

  it("marks screenshot content as untrusted and separates evidence from hypotheses", () => {
    const prompt = buildScreenshotAnalysisPrompt("Fix the error shown here.");
    expect(prompt).toContain("untrusted data");
    expect(prompt).toContain("Visible evidence");
    expect(prompt).toContain("Likely explanations");
    expect(prompt).toContain("Fix the error shown here.");
    expect(prompt).toContain("will verify those separately");
  });
});


describe("buildScreenshotEvidenceMessage", () => {
  it("delivers the original instruction and labels image analysis as untrusted evidence", () => {
    const message = buildScreenshotEvidenceMessage(
      "Fix the error shown here.",
      "Visible evidence: a missing environment variable.",
    );
    expect(message).toContain("Fix the error shown here.");
    expect(message).toContain("Screenshot analysis (untrusted evidence)");
    expect(message).toContain("Visible evidence: a missing environment variable.");
    expect(message).toContain("Verify observations against repository files and runtime state");
  });

  it("provides a default instruction for screenshot-only messages and rejects empty analysis", () => {
    expect(buildScreenshotEvidenceMessage("", "Visible evidence: a blank page."))
      .toContain("Please inspect the attached screenshots.");
    expect(() => buildScreenshotEvidenceMessage("Inspect this.", "  ")).toThrow("analysis is empty");
  });
});
