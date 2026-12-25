import { describe, expect, it } from "vitest";
import { buildNativeOAuthCallback } from "./native-callback.js";

describe("buildNativeOAuthCallback", () => {
  it("forwards a valid authorization code and state to the fixed native scheme", () => {
    const result = buildNativeOAuthCallback("?code=abc123&state=state123&iss=https%3A%2F%2Fauth.example.test");
    expect(result).toBe("engineeringdirector://oauth/callback?state=state123&code=abc123&iss=https%3A%2F%2Fauth.example.test/");
  });

  it("forwards a standards-shaped OAuth error without an authorization code", () => {
    const result = buildNativeOAuthCallback("?error=access_denied&error_description=User+denied&state=xyz");
    const parsed = new URL(result!);
    expect(parsed.protocol).toBe("engineeringdirector:");
    expect(parsed.searchParams.get("error")).toBe("access_denied");
    expect(parsed.searchParams.get("error_description")).toBe("User denied");
    expect(parsed.searchParams.get("state")).toBe("xyz");
    expect(parsed.searchParams.has("code")).toBe(false);
  });

  it("rejects missing state, missing result, and malformed error values", () => {
    expect(buildNativeOAuthCallback("?code=abc")).toBeNull();
    expect(buildNativeOAuthCallback("?state=abc")).toBeNull();
    expect(buildNativeOAuthCallback("?error=bad%0Avalue&state=abc")).toBeNull();
  });

  it("rejects oversized state and authorization codes", () => {
    expect(buildNativeOAuthCallback(`?code=abc&state=${"x".repeat(1025)}`)).toBeNull();
    expect(buildNativeOAuthCallback(`?code=${"x".repeat(8193)}&state=abc`)).toBeNull();
  });

  it("does not forward arbitrary redirect targets or untrusted issuer URLs", () => {
    const result = buildNativeOAuthCallback(
      "?code=abc&state=xyz&iss=http%3A%2F%2Fevil.example&redirect_uri=https%3A%2F%2Fevil.example",
    );
    const parsed = new URL(result!);
    expect(parsed.origin).toBe("null");
    expect(parsed.protocol).toBe("engineeringdirector:");
    expect(parsed.searchParams.has("redirect_uri")).toBe(false);
    expect(parsed.searchParams.has("iss")).toBe(false);
  });
});
