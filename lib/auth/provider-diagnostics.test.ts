import { describe, expect, it } from "vitest";
import { getSafeProviderErrorDetails } from "./provider-diagnostics";

describe("safe Neon Auth provider diagnostics", () => {
  it("retains a machine-readable provider error code", async () => {
    const response = Response.json({ code: "INVALID_EMAIL_OR_PASSWORD", message: "private details" }, { status: 401 });
    await expect(getSafeProviderErrorDetails(response)).resolves.toEqual({ providerCode: "INVALID_EMAIL_OR_PASSWORD" });
    await expect(response.json()).resolves.toMatchObject({ message: "private details" });
  });

  it("does not expose free-form messages or identifiers as codes", async () => {
    const response = Response.json({ error: "Login failed for lebowskism@gmail.com" }, { status: 401 });
    await expect(getSafeProviderErrorDetails(response)).resolves.toEqual({ providerCode: null });
  });

  it("handles non-JSON provider responses", async () => {
    const response = new Response("upstream failure", { status: 502 });
    await expect(getSafeProviderErrorDetails(response)).resolves.toEqual({ providerCode: null });
  });
});
