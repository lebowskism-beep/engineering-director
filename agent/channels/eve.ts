import { localDev, placeholderAuth, vercelOidc } from "eve/channels/auth";
import { type EveAuthFn, eveChannel } from "eve/channels/eve";
import { neonManagedAuth } from "../../src/auth/neon-managed-auth.js";

// Browser callers authenticate with Neon Managed Better Auth and must prove
// active membership in the selected tenant. Vercel OIDC remains available for
// trusted service callers. The local development shim is loopback-only and
// never admits production requests; it supplies the user principal and info
// permission required by the local TUI and offline/remote eval harness.
const localDevAuth = localDev();
const localDevUser: EveAuthFn = async (request) => {
  const local = await localDevAuth(request);
  return local
    ? { ...local, allowAgentInfo: true, principalType: "user" }
    : null;
};

// placeholderAuth keeps every other production request closed.
export default eveChannel({
  auth: [neonManagedAuth(), vercelOidc(), localDevUser, placeholderAuth()],
});
