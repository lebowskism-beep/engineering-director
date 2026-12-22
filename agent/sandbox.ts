import { defineSandbox } from "eve/sandbox";
import { JustBashSandbox } from "eve/sandbox/just-bash";
import { VercelSandbox } from "eve/sandbox/vercel";

const deployed = process.env.VERCEL === "1";

// Local development uses Eve's constrained just-bash fallback.
// Hosted execution uses Vercel Sandbox with network egress disabled.
export const environment = deployed
  ? VercelSandbox.environment({
      resources: { vcpus: 1 },
      networkPolicy: "deny-all",
    })
  : JustBashSandbox.environment({ autoInstall: false });

export default defineSandbox(() => environment.open());
