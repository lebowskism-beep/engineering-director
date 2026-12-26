import { readFile } from "node:fs/promises";

const CONFIG_PATH = new URL("../config/preview-auth-branches.json", import.meta.url);

export function validatePreviewAuthConfig(env, config) {
  if (env.VERCEL_ENV !== "preview") return { skipped: true, reason: "not a Vercel Preview build" };

  const gitBranch = env.VERCEL_GIT_COMMIT_REF;
  if (!gitBranch) throw new Error("VERCEL_GIT_COMMIT_REF is missing; cannot select a Neon Auth branch mapping.");

  const expected = config[gitBranch];
  if (!expected) throw new Error('No approved Neon Auth branch mapping exists for Preview Git branch "' + gitBranch + '". Provision and verify the Neon application/Auth branch, then add an explicit mapping.');

  const actualBase = env.NEON_AUTH_BASE_URL?.replace(/\/$/, "");
  const actualBrowser = env.NEXT_PUBLIC_NEON_AUTH_URL?.replace(/\/$/, "");
  const actualJwks = env.NEON_AUTH_JWKS_URL?.replace(/\/$/, "");
  const expectedBase = expected.authBaseUrl.replace(/\/$/, "");
  const expectedBrowser = expected.authBaseUrl.replace(/\/$/, "");
  const expectedJwks = expected.jwksUrl.replace(/\/$/, "");

  if (actualBase !== expectedBase) throw new Error("NEON_AUTH_BASE_URL does not match the approved Neon Auth branch mapping.");
  if (actualBrowser !== expectedBrowser) throw new Error("NEXT_PUBLIC_NEON_AUTH_URL does not match the approved Neon Auth branch mapping.");
  if (actualJwks !== expectedJwks) throw new Error("NEON_AUTH_JWKS_URL does not match the approved Neon Auth branch mapping.");
  if (actualBase !== actualBrowser) throw new Error("Server and browser Neon Auth URLs differ.");

  const branchUrl = env.VERCEL_BRANCH_URL;
  if (!branchUrl) throw new Error("VERCEL_BRANCH_URL is missing; cannot verify the stable Preview branch origin.");
  const actualOrigin = branchUrl.startsWith("https://") ? branchUrl : "https://" + branchUrl;
  if (new URL(actualOrigin).origin !== expected.trustedOrigin) {
    throw new Error("VERCEL_BRANCH_URL does not match the stable Neon Auth trusted origin. Use the stable branch alias, not a per-deployment hostname.");
  }

  return { skipped: false, gitBranch, expected };
}

async function probeAuth(expected) {
  const jwksResponse = await fetch(expected.jwksUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!jwksResponse.ok) throw new Error("Neon Auth JWKS probe failed with HTTP " + jwksResponse.status + ".");
  const jwks = await jwksResponse.json();
  if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) {
    throw new Error("Neon Auth JWKS response did not contain any signing keys.");
  }

  const sessionUrl = new URL("get-session", expected.authBaseUrl.endsWith("/") ? expected.authBaseUrl : expected.authBaseUrl + "/");
  const sessionResponse = await fetch(sessionUrl, {
    method: "GET",
    headers: {
      accept: "application/json",
      origin: expected.trustedOrigin,
    },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!sessionResponse.ok) throw new Error("Neon Auth session/CORS probe failed with HTTP " + sessionResponse.status + ".");
  if (sessionResponse.headers.get("access-control-allow-origin") !== expected.trustedOrigin) {
    throw new Error("Neon Auth did not allow the stable Preview branch origin. Check the branch trusted-origin list.");
  }
  if (sessionResponse.headers.get("access-control-allow-credentials") !== "true") {
    throw new Error("Neon Auth did not allow credentialed browser requests from the stable Preview branch origin.");
  }
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  try {
    const config = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
    const result = validatePreviewAuthConfig(process.env, config);
    if (result.skipped) {
      console.log("Preview Auth guard skipped: " + result.reason + ".");
    } else {
      await probeAuth(result.expected);
      console.log("Preview Auth guard passed: Git branch " + result.gitBranch + " -> Neon " +
        result.expected.neonBranchName + " (" + result.expected.neonBranchId +
        "); stable origin and JWKS are reachable.");
    }
  } catch (error) {
    console.error("Preview Auth guard FAILED: " + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
