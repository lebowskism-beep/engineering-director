import { localDev, placeholderAuth, vercelOidc } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";

// Keep the HTTP API restricted to trusted Vercel callers and local development.
// placeholderAuth() deliberately fails closed in production when no real
// end-user authentication provider has been configured.
export default eveChannel({
  auth: [vercelOidc(), localDev(), placeholderAuth()],
});
