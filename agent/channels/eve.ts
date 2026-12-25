import { timingSafeEqual } from "node:crypto";
import { localDev, placeholderAuth, vercelOidc } from "eve/channels/auth";
import { type EveAuthFn, eveChannel } from "eve/channels/eve";
import { neonManagedAuth } from "../../src/auth/neon-managed-auth.js";

// Web and native callers authenticate with Neon Managed Better Auth and must
// prove active membership in the selected tenant. Self-hosted withEve rewrites
// the request to the local Eve service and forwards the caller's Authorization
// header. The Vercel output-service route has its own platform OIDC caller, so
// retain that authenticator only in the legacy Vercel runtime until cutover.
// The local development shim is loopback-only and never admits production requests.
const localDevAuth = localDev();
const localDevUser: EveAuthFn = async (request) => {
  const local = await localDevAuth(request);
  return local
    ? { ...local, allowAgentInfo: true, principalType: "user" }
    : null;
};

// CI-only bearer auth lets the restart harness address a separately running
// Eve dev process. It is disabled unless GitHub Actions, mock models, and a
// per-run random token are all present. It is not a production auth mechanism.
const ciRestartAuth: EveAuthFn = async (request) => {
  if (
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.EVE_MOCK_MODEL !== "1"
  ) {
    return null;
  }

  const expected = process.env.EVE_EVAL_AUTH_TOKEN;
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/i.exec(authorization);
  if (!expected || !match) return null;

  const supplied = Buffer.from(match[1], "utf8");
  const secret = Buffer.from(expected, "utf8");
  if (supplied.length !== secret.length || !timingSafeEqual(supplied, secret)) {
    return null;
  }

  return {
    attributes: {},
    authenticator: "ci-restart-test",
    principalId: "ci-restart-test",
    principalType: "user",
    allowAgentInfo: true,
  };
};

// placeholderAuth keeps every other production request closed.
const vercelServiceAuth = process.env.VERCEL === "1" ? [vercelOidc()] : [];

export default eveChannel({
  // CI's tightly gated synthetic bearer must be checked before the Neon
  // verifier, which correctly treats an unknown bearer as an auth failure.
  auth: [ciRestartAuth, neonManagedAuth(), ...vercelServiceAuth, localDevUser, placeholderAuth()],
});
