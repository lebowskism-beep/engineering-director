import { createAuthClient } from "@neon/auth/next";

// Match the already-working main application's Neon Managed Auth adapter.
// The Preview build supplies NEXT_PUBLIC_NEON_AUTH_URL.
export const authClient = createAuthClient();
