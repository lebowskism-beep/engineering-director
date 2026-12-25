const baseUrl = process.env.NEON_AUTH_BASE_URL;
const email = process.env.PREVIEW_AUTH_TEST_EMAIL;
const password = process.env.PREVIEW_AUTH_TEST_PASSWORD;
const origin = process.env.PREVIEW_AUTH_TEST_ORIGIN;

if (!baseUrl || !email || !password || !origin) {
  throw new Error("Set NEON_AUTH_BASE_URL, PREVIEW_AUTH_TEST_EMAIL, PREVIEW_AUTH_TEST_PASSWORD, and PREVIEW_AUTH_TEST_ORIGIN to run the dedicated Preview credential acceptance test.");
}

const endpoint = (path) => new URL(path, baseUrl.endsWith("/") ? baseUrl : baseUrl + "/");
const signIn = await fetch(endpoint("sign-in/email"), {
  method: "POST",
  headers: {
    accept: "application/json",
    "content-type": "application/json",
    origin,
  },
  body: JSON.stringify({ email, password }),
  redirect: "manual",
  cache: "no-store",
});

if (!signIn.ok) {
  const payload = await signIn.json().catch(() => null);
  const code = payload && typeof payload.code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(payload.code)
    ? payload.code
    : "unclassified_provider_rejection";
  throw new Error("Dedicated Preview credential sign-in failed: HTTP " + signIn.status + ", providerCode=" + code);
}

const setCookies = typeof signIn.headers.getSetCookie === "function"
  ? signIn.headers.getSetCookie()
  : [signIn.headers.get("set-cookie")].filter(Boolean);
const cookie = setCookies.map((value) => value.split(";")[0]).join("; ");
if (!cookie) throw new Error("Credential sign-in returned success but no session cookie.");

const session = await fetch(endpoint("get-session"), {
  headers: { accept: "application/json", origin, cookie },
  cache: "no-store",
});
if (!session.ok) throw new Error("Session verification failed: HTTP " + session.status);
const sessionData = await session.json();
if (sessionData?.user?.email?.toLowerCase() !== email.toLowerCase()) {
  throw new Error("Session verification did not return the dedicated test account.");
}

console.log("Dedicated Preview credential acceptance passed: provider accepted credentials and issued a session for the configured test account.");
