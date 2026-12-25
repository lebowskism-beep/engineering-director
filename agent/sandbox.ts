import { defineSandbox } from "eve/sandbox";
import { JustBashSandbox } from "eve/sandbox/just-bash";
import { VercelSandbox } from "eve/sandbox/vercel";
import { createSpritesSandboxProvider } from "./providers/sprites-sandbox.js";
import { resolveSessionSandboxProvider } from "./lib/sandbox-selection.js";

const provider = resolveSessionSandboxProvider(
  process.env.ENGINEERING_DIRECTOR_SANDBOX_PROVIDER,
  process.env.VERCEL === "1",
);

// The free local JustBash sandbox is the default. Vercel and Sprites require
// explicit operator selection because hosted sandbox usage may be metered.
export const environment =
  provider === "sprites"
    ? createSpritesSandboxProvider({
        token: process.env.SPRITES_API_TOKEN ?? "",
      }).environment({ idleTimeoutMs: 300_000 })
    : provider === "vercel"
      ? VercelSandbox.environment({
          resources: { vcpus: 1 },
          networkPolicy: "deny-all",
        })
      : JustBashSandbox.environment({ autoInstall: false });

export default defineSandbox(() => environment.open());
