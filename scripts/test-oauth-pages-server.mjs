import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const port = 4387;
const authUrl = "https://preview-auth.invalid/neondb/auth";
const child = spawn("pnpm", ["exec", "next", "start", "apps/oauth-pages", "--hostname", "127.0.0.1", "--port", String(port)], {
  env: {
    ...process.env,
    PORT: String(port),
    NEXT_PUBLIC_NEON_AUTH_URL: authUrl,
    NEON_AUTH_BASE_URL: authUrl,
    NEON_AUTH_COOKIE_SECRET: "ci-only-oauth-cookie-secret-not-for-deployment-000000000000",
    NODE_ENV: "production",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let output = "";
child.stdout.on("data", (chunk) => { output += chunk.toString(); });
child.stderr.on("data", (chunk) => { output += chunk.toString(); });

async function request(path) {
  return await fetch(`http://127.0.0.1:${port}${path}`);
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`OAuth Next.js server exited early: ${output}`);
    try {
      const response = await request("/health");
      await response.text();
      if (response.ok) { ready = true; break; }
    } catch {}
    await delay(500);
  }
  if (!ready) throw new Error(`OAuth Next.js server did not become ready: ${output}`);

  for (const path of ["/auth/sign-in", "/auth/consent", "/oauth/callback"]) {
    const response = await request(path);
    if (response.status !== 200) throw new Error(`${path} returned HTTP ${response.status}`);
    const html = await response.text();
    if (!html.includes("<html")) throw new Error(`${path} did not return an HTML document`);
    const csp = response.headers.get("content-security-policy") ?? "";
    if (!csp.includes("frame-ancestors 'none'")) throw new Error(`${path} is missing frame-ancestors CSP`);
    if (response.headers.get("x-frame-options") !== "DENY") throw new Error(`${path} is missing X-Frame-Options: DENY`);
    if (response.headers.get("referrer-policy") !== "no-referrer") throw new Error(`${path} is missing Referrer-Policy: no-referrer`);
    if (response.headers.get("x-robots-tag") !== "noindex, nofollow") throw new Error(`${path} is not marked noindex`);
    if (!response.headers.get("cache-control")?.includes("no-store")) throw new Error(`${path} must not be cached`);
  }

  const missing = await request("/not-a-real-page");
  await missing.text();
  if (missing.status !== 404) throw new Error(`Unknown route returned HTTP ${missing.status}, expected 404`);
  process.stdout.write("OAuth Next.js server passed route and security-header checks.\n");
} finally {
  if (child.exitCode === null) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await exited;
  }
}
