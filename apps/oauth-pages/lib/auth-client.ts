import { createAuthClient } from "@neon/auth";
import { BetterAuthReactAdapter } from "@neon/auth/react/adapters";

const authUrl = process.env.NEXT_PUBLIC_NEON_AUTH_URL;
if (!authUrl) {
  throw new Error("NEXT_PUBLIC_NEON_AUTH_URL is required to build the OAuth pages.");
}

// The React adapter exposes Neon Managed Auth's fixed client plugin set,
// including the OAuth provider client methods used by login and consent pages.
export const authClient = createAuthClient(authUrl, {
  adapter: BetterAuthReactAdapter(),
});
