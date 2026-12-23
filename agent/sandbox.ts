import { defineSandbox } from "eve/sandbox";
import { JustBashSandbox } from "eve/sandbox/just-bash";
import { VercelSandbox } from "eve/sandbox/vercel";
import { createSpritesSandboxProvider } from "./providers/sprites-sandbox.js";

const deployed = process.env.VERCEL === "1";
const useSprites = process.env.ENGINEERING_DIRECTOR_SANDBOX_PROVIDER === "sprites";

// Sprites is opt-in until live no-customer-data conformance checks pass.
// Do not enable it merely because a token is present.
export const environment = useSprites
  ? createSpritesSandboxProvider({
      token: process.env.SPRITES_API_TOKEN ?? "",
    }).environment({ idleTimeoutMs: 300_000 })
  : deployed
    ? VercelSandbox.environment({
        resources: { vcpus: 1 },
        networkPolicy: "deny-all",
      })
    : JustBashSandbox.environment({ autoInstall: false });

export default defineSandbox(() => environment.open());
