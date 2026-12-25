import { describe, expect, it } from "vitest";
import {
  MAX_SCREENSHOT_COUNT,
  MAX_SCREENSHOT_BYTES,
  MAX_SCREENSHOT_TOTAL_BYTES,
  MAX_SCREENSHOT_PIXELS,
  buildScreenshotAnalysisPrompt,
  buildScreenshotEvidenceMessage,
  hasLocalVisionCapability,
  validateScreenshotImages,
  ScreenshotInputError,
} from "./screenshot-input.js";

const png = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x0f, 0xa0, 0x00, 0x00, 0x0f, 0xa0,
]);

describe("screenshot input validation", () => {
  it("accepts a PNG with a matching file signature", () => {
    expect(validateScreenshotImages([{ mimeType: "image/png", bytes: png }])).toEqual([
      { mimeType: "image/png", bytes: png },
    ]);
  });

  it("reads JPEG frame dimensions before accepting the image", () => {
    const jpeg = new Uint8Array([0xff,0xd8,0xff,0xc0,0x00,0x0b,0x08,0x03,0xe8,0x03,0xe8,0x01,0x01,0x11,0x00]);
    expect(validateScreenshotImages([{ mimeType: "image/jpeg", bytes: jpeg }])).toHaveLength(1);
    const tooLarge = new Uint8Array(jpeg);
    tooLarge[7] = 0x13; tooLarge[8] = 0x88; tooLarge[9] = 0x13; tooLarge[10] = 0x88;
    expect(() => validateScreenshotImages([{ mimeType: "image/jpeg", bytes: tooLarge }]))
      .toThrow(/16 megapixels or smaller/);
  });

  it("reads extended WebP dimensions without signed 32-bit truncation", () => {
    const webp = new Uint8Array(30);
    webp.set([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50,0x56,0x50,0x38,0x58], 0);
    webp[24] = 0x7f; webp[25] = 0x96; webp[26] = 0x98;
    webp[27] = 0x01; webp[28] = 0x00; webp[29] = 0x00;
    expect(() => validateScreenshotImages([{ mimeType: "image/webp", bytes: webp }]))
      .toThrow(/16 megapixels or smaller/);
  });

  it("rejects screenshots whose decoded pixel count exceeds the server limit", () => {
    const oversized = new Uint8Array(png);
    oversized[16] = 0x00; oversized[17] = 0x00; oversized[18] = 0x13; oversized[19] = 0x88;
    expect(() => validateScreenshotImages([{ mimeType: "image/png", bytes: oversized }]))
      .toThrow(/16 megapixels or smaller/);
    expect(MAX_SCREENSHOT_PIXELS).toBe(16_000_000);
  });

  it("rejects a PNG header with an invalid IHDR chunk length", () => {
    const malformed = new Uint8Array(png);
    malformed[11] = 12;
    expect(() => validateScreenshotImages([{ mimeType: "image/png", bytes: malformed }]))
      .toThrow(/dimensions could not be validated/);
  });

  it("rejects truncated dimension headers instead of passing them to the decoder", () => {
    expect(() => validateScreenshotImages([{
      mimeType: "image/png",
      bytes: png.subarray(0, 12),
    }])).toThrow(/dimensions could not be validated/);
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
