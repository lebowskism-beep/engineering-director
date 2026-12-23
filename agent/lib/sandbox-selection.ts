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
        "The hosted session sandbox is disabled by default. Explicitly select a metered provider with ENGINEERING_DIRECTOR_SANDBOX_PROVIDER only after authorizing its cost.",
      );
    }
    return "local";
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
