import { ALLOW_METERED_EXECUTION } from "../../src/security/spend-policy.js";

export type SessionSandboxProvider = "local" | "vercel" | "sprites";

/**
 * Keep the no-cost local sandbox as the default. Hosted Vercel and Sprites
 * providers are optional and must be selected explicitly by the operator.
 */
export function resolveSessionSandboxProvider(
  value: string | undefined,
  deployed: boolean,
): SessionSandboxProvider {
  if (value === undefined || value === "") {
    if (deployed) {
      throw new Error(
        "The hosted session sandbox is disabled by default. Explicitly select a provider with ENGINEERING_DIRECTOR_SANDBOX_PROVIDER; Vercel and Sprites may be metered.",
      );
    }
    return "local";
  }
  // JustBash is an in-process interpreter with a virtual filesystem. It does
  // not provision a hosted microVM and is safe to select explicitly on Vercel.
  if (value === "local") return "local";
  if (value === "sprites" || value === "vercel") {
    if (!ALLOW_METERED_EXECUTION) {
      throw new Error("Remote Sprites and Vercel session sandboxes are disabled by Apprentice's zero-spend policy.");
    }
  }
  if (value === "sprites") return "sprites";
  if (value === "vercel") {
    if (!deployed) {
      throw new Error("The Vercel session sandbox can only be selected in the hosted Vercel runtime.");
    }
    return "vercel";
  }
  throw new Error(`Session sandbox provider "${value}" is not installed.`);
}
