import { describe, expect, it } from "vitest";
import { getRedirectDestination } from "../../../lib/auth/oauth.js";

describe("getRedirectDestination", () => {
  it("shows the host for an HTTPS redirect", () => {
    expect(getRedirectDestination("https://mobile.example.test/oauth/callback"))
      .toBe("mobile.example.test");
  });

  it("supports native application redirect schemes", () => {
    expect(getRedirectDestination("engineeringdirector://oauth/callback"))
      .toBe("oauth");
  });

  it("returns a safe label for malformed redirect values", () => {
    expect(getRedirectDestination("not a valid URL"))
      .toBe("Invalid redirect URI");
  });
});
