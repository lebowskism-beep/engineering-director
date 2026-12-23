import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

const output = join(process.cwd(), "apps/oauth-pages", "out");
const expected = [
  "index.html",
  "auth/sign-in/index.html",
  "auth/consent/index.html",
  "oauth/callback/index.html",
];

for (const relative of expected) {
  const path = join(output, relative);
  await access(path);
  const html = await readFile(path, "utf8");
  if (!html.includes("<html")) throw new Error(`Static export is not HTML: ${relative}`);
}

const login = await readFile(join(output, "auth/sign-in/index.html"), "utf8");
const consent = await readFile(join(output, "auth/consent/index.html"), "utf8");
const callback = await readFile(join(output, "oauth/callback/index.html"), "utf8");

if (!login.includes("Sign in to continue")) throw new Error("Sign-in page title missing from static export.");
if (!consent.includes("Authorize access?")) throw new Error("Consent page title missing from static export.");
if (!callback.includes("Returning to the app")) throw new Error("Native callback bridge page missing from static export.");

process.stdout.write("OAuth static export contains login, consent, and native callback pages.\n");
