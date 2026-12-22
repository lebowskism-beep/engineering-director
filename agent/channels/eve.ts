import { localDev, placeholderAuth, vercelOidc } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";
import { neonManagedAuth } from "../../src/auth/neon-managed-auth.js";

// Browser callers authenticate with Neon Managed Better Auth and must prove
// active membership in the selected tenant. Vercel OIDC remains available for
// trusted service callers; localDev is restricted to local development.
// placeholderAuth keeps every other production request closed.
export default eveChannel({
  auth: [neonManagedAuth(), vercelOidc(), localDev(), placeholderAuth()],
});
