import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MAX_NPM_ARTIFACT_BYTES,
  verifyNpmArtifactIntegrity,
} from "./npm-integrity.js";

function sri(algorithm: "sha1" | "sha256" | "sha384" | "sha512", bytes: Uint8Array): string {
  return `${algorithm}-${createHash(algorithm).update(bytes).digest("base64")}`;
}

describe("verifyNpmArtifactIntegrity", () => {
  const artifact = Buffer.from("known package artifact bytes");

  it("verifies exact artifact bytes using SHA-512", () => {
    expect(verifyNpmArtifactIntegrity(sri("sha512", artifact), artifact)).toMatchObject({
      status: "verified",
      algorithm: "sha512",
      weak: false,
      artifactBytes: artifact.byteLength,
    });
  });

  it("rejects modified artifact bytes", () => {
    expect(verifyNpmArtifactIntegrity(
      sri("sha512", artifact),
      Buffer.from("modified artifact bytes"),
    )).toMatchObject({ status: "mismatch", algorithm: "sha512" });
  });

  it("uses the strongest supplied algorithm and does not fall back to weaker hashes", () => {
    const metadata = `${sri("sha512", Buffer.from("different bytes"))} ${sri("sha256", artifact)}`;
    expect(verifyNpmArtifactIntegrity(metadata, artifact)).toMatchObject({
      status: "mismatch",
      algorithm: "sha512",
    });
  });

  it("accepts any matching digest at the strongest supplied algorithm", () => {
    const metadata = `${sri("sha512", Buffer.from("other bytes"))} ${sri("sha512", artifact)} ${sri("sha256", artifact)}`;
    expect(verifyNpmArtifactIntegrity(metadata, artifact).status).toBe("verified");
  });

  it("reports SHA-1 verification as weak", () => {
    expect(verifyNpmArtifactIntegrity(sri("sha1", artifact), artifact)).toMatchObject({
      status: "verified",
      algorithm: "sha1",
      weak: true,
    });
  });

  it("distinguishes missing and malformed metadata", () => {
    expect(verifyNpmArtifactIntegrity(null, artifact).status).toBe("missing");
    expect(verifyNpmArtifactIntegrity("sha512-YWJj", artifact).status).toBe("malformed");
    expect(verifyNpmArtifactIntegrity("md5-YWJj", artifact).status).toBe("malformed");
  });

  it("rejects artifacts above the bounded verification size", () => {
    const oversized = new Uint8Array(MAX_NPM_ARTIFACT_BYTES + 1);
    expect(verifyNpmArtifactIntegrity(sri("sha512", artifact), oversized)).toMatchObject({
      status: "too-large",
      artifactBytes: MAX_NPM_ARTIFACT_BYTES + 1,
    });
  });
});
