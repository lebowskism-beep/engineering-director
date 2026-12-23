import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("./out/", import.meta.url)));
const authUrl = process.env.NEXT_PUBLIC_NEON_AUTH_URL;
if (!authUrl) throw new Error("NEXT_PUBLIC_NEON_AUTH_URL is required.");
const authOrigin = new URL(authUrl).origin;
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port.");

const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".ico", "image/x-icon"],
  [".woff2", "font/woff2"],
]);

const csp = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  `connect-src 'self' ${authOrigin}`,
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
].join("; ");

function headersFor(pathname, contentType) {
  const isHtml = contentType.startsWith("text/html");
  const isHashedAsset = pathname.startsWith("/_next/static/");
  return {
    "content-type": contentType,
    "content-security-policy": csp,
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex, nofollow",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "cache-control": isHtml ? "no-store" : isHashedAsset ? "public, max-age=31536000, immutable" : "public, max-age=3600",
  };
}

function respond(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy": csp,
    "x-robots-tag": "noindex, nofollow",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    ...extraHeaders,
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    respond(res, 405, "Method not allowed.", { allow: "GET, HEAD" });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
  } catch {
    respond(res, 400, "Invalid request path.");
    return;
  }

  if (pathname === "/health" || pathname === "/health/") {
    respond(res, 200, "ok", {
      "content-type": "text/plain; charset=utf-8",
      "content-security-policy": csp,
      "strict-transport-security": "max-age=31536000; includeSubDomains",
    });
    return;
  }

  const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let target = resolve(root, relativePath);
  if (target !== root && !target.startsWith(root + sep)) {
    respond(res, 400, "Invalid request path.");
    return;
  }

  try {
    const info = await stat(target);
    if (info.isDirectory()) {
      if (!pathname.endsWith("/")) {
        res.writeHead(308, { location: `${pathname}/`, "cache-control": "no-store" });
        res.end();
        return;
      }
      target = resolve(target, "index.html");
    }
  } catch {
    respond(res, 404, "Not found.");
    return;
  }

  try {
    const body = await readFile(target);
    const contentType = contentTypes.get(extname(target).toLowerCase()) ?? "application/octet-stream";
    res.writeHead(200, headersFor(pathname, contentType));
    if (req.method === "HEAD") res.end();
    else res.end(body);
  } catch {
    respond(res, 404, "Not found.");
  }
});

server.listen(port, "0.0.0.0", () => {
  process.stdout.write(`OAuth pages server listening on ${port}\n`);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
