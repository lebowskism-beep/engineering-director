import { DefaultSandbox, defineSandbox } from "eve/sandbox";

// Network-capable providers must never inherit the default allow-all egress.
// Local just-bash fallback has no real network stack; Vercel/Docker are locked down.
export const environment = DefaultSandbox.environment({
  vercel: {
    resources: { vcpus: 1 },
    networkPolicy: "deny-all",
  },
  docker: {
    networkPolicy: "deny-all",
  },
});

export default defineSandbox(() => environment.open());
