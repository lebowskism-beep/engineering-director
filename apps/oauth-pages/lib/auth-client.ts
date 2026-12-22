import { createAuthClient } from "@neon/auth";

const authUrl = process.env.NEXT_PUBLIC_NEON_AUTH_URL;
if (!authUrl) {
  throw new Error("NEXT_PUBLIC_NEON_AUTH_URL is required to build the OAuth pages.");
}

export const authClient = createAuthClient(authUrl);
