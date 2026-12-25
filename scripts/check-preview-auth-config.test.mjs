import { describe, expect, it } from "vitest";
import { validatePreviewAuthConfig } from "./check-preview-auth-config.mjs";

const mapping = {
  "feat/preview-tenant-db-boundary": {
    neonProjectId: "still-sun-84911556",
    neonBranchId: "br-soft-lab-bo3vkdfp",
    neonBranchName: "preview/feat/android-native-client-final",
    authBaseUrl: "https://ep-dark-night-bopev3ad.neonauth.c-11.us-east-2.aws.neon.tech/neondb/auth",
    jwksUrl: "https://ep-dark-night-bopev3ad.neonauth.c-11.us-east-2.aws.neon.tech/neondb/auth/.well-known/jwks.json",
    trustedOrigin: "https://engineering-director-git-feat-preview-tenan-2c9cd3-kung-fu-drew.vercel.app",
  },
};

const validEnv = {
  VERCEL_ENV: "preview",
  VERCEL_GIT_COMMIT_REF: "feat/preview-tenant-db-boundary",
  VERCEL_BRANCH_URL: "engineering-director-git-feat-preview-tenan-2c9cd3-kung-fu-drew.vercel.app",
  NEON_AUTH_BASE_URL: mapping["feat/preview-tenant-db-boundary"].authBaseUrl,
  NEXT_PUBLIC_NEON_AUTH_URL: mapping["feat/preview-tenant-db-boundary"].authBaseUrl,
  NEON_AUTH_JWKS_URL: mapping["feat/preview-tenant-db-boundary"].jwksUrl,
};

describe("Preview Neon Auth configuration guard", () => {
  it("skips non-Preview environments", () => {
    expect(validatePreviewAuthConfig({ VERCEL_ENV: "production" }, mapping).skipped).toBe(true);
  });
  it("accepts the explicitly approved app/Auth branch and stable origin mapping", () => {
    expect(validatePreviewAuthConfig(validEnv, mapping).skipped).toBe(false);
  });
  it("fails closed when a Preview Git branch has no Neon mapping", () => {
    expect(() => validatePreviewAuthConfig({ ...validEnv, VERCEL_GIT_COMMIT_REF: "feat/new-unprovisioned-branch" }, mapping))
      .toThrow(/No approved Neon Auth branch mapping/);
  });
  it("rejects an Auth endpoint from a different Neon branch", () => {
    expect(() => validatePreviewAuthConfig({ ...validEnv, NEON_AUTH_BASE_URL: "https://wrong-branch.neonauth.example/neondb/auth" }, mapping))
      .toThrow(/NEON_AUTH_BASE_URL does not match/);
  });
  it("rejects server/browser URL drift", () => {
    expect(() => validatePreviewAuthConfig({ ...validEnv, NEXT_PUBLIC_NEON_AUTH_URL: "https://another-branch.neonauth.example/neondb/auth" }, mapping))
      .toThrow(/NEXT_PUBLIC_NEON_AUTH_URL does not match/);
  });
  it("rejects a stale or mismatched JWKS endpoint", () => {
    expect(() => validatePreviewAuthConfig({ ...validEnv, NEON_AUTH_JWKS_URL: "https://wrong-branch.neonauth.example/jwks.json" }, mapping))
      .toThrow(/NEON_AUTH_JWKS_URL does not match/);
  });
  it("rejects per-deployment URLs instead of the stable trusted branch origin", () => {
    expect(() => validatePreviewAuthConfig({ ...validEnv, VERCEL_BRANCH_URL: "engineering-director-randomhash-kung-fu-drew.vercel.app" }, mapping))
      .toThrow(/stable Neon Auth trusted origin/);
  });
});
