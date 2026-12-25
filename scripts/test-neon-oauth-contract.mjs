import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createAuthClient } from "@neon/auth";
import { BetterAuthReactAdapter } from "@neon/auth/react/adapters";
import { createRemoteJWKSet, jwtVerify } from "jose";

const authBaseUrl = requiredEnv("NEON_AUTH_BASE_URL");
const jwksUrl = requiredEnv("NEON_AUTH_JWKS_URL");
const clientId = requiredEnv("NEON_OAUTH_CLIENT_ID");
const resource = requiredEnv("NEON_OAUTH_RESOURCE");
const redirectUri = requiredEnv("NEON_OAUTH_REDIRECT_URI");
const pageOrigin = requiredEnv("NEON_OAUTH_PAGE_ORIGIN");

const authUrl = new URL(authBaseUrl);
const authOrigin = authUrl.origin;
const authHost = authUrl.host;
const jwks = createRemoteJWKSet(new URL(jwksUrl));
const cookies = new Map();
const nativeFetch = globalThis.fetch.bind(globalThis);

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function updateCookies(response) {
  const setCookies = response.headers.getSetCookie?.() ?? [];
  for (const line of setCookies) {
    const [pair, ...attributes] = line.split(";");
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (attributes.some((attribute) => /^\\s*max-age=0\\s*$/i.test(attribute))) {
      cookies.delete(name);
    } else {
      cookies.set(name, value);
    }
  }
}

globalThis.fetch = async (input, init = {}) => {
  const requestUrl = new URL(input instanceof Request ? input.url : String(input));
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));

  if (requestUrl.host === authHost && cookies.size > 0) {
    headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
  }

  const response = await nativeFetch(input, {
    ...init,
    headers,
    credentials: "include",
  });
  if (requestUrl.host === authHost) updateCookies(response);
  return response;
};

async function jsonResponse(response, label) {
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${label} returned non-JSON HTTP ${response.status}.`);
  }
  if (!response.ok) {
    const reason = body.message ?? body.error_description ?? body.error ?? "request failed";
    throw new Error(`${label} returned HTTP ${response.status}: ${String(reason).slice(0, 240)}`);
  }
  return body;
}

async function verifyJwt(token, options, label) {
  try {
    return await jwtVerify(token, jwks, {
      algorithms: ["EdDSA"],
      requiredClaims: ["iss", "aud", "sub", "exp"],
      ...options,
    });
  } catch {
    throw new Error(`${label} failed signature or claim validation.`);
  }
}

const authClient = createAuthClient(authBaseUrl, {
  adapter: BetterAuthReactAdapter({
    fetchOptions: {
      credentials: "include",
      headers: { Origin: pageOrigin },
    },
  }),
});

const email = `engineering-director-ci-${randomUUID()}@example.com`;
const password = randomBytes(32).toString("base64url");
let testUserId;

try {
  const signUp = await authClient.signUp.email({
    email,
    password,
    name: "Engineering Director OAuth Contract Test",
  });
  if (signUp.error) {
    throw new Error(`Preview test sign-up failed: ${signUp.error.message}`);
  }

  testUserId = signUp.data?.user?.id;
  if (typeof testUserId !== "string" || testUserId.length === 0) {
    throw new Error("Preview test sign-up did not return a user ID.");
  }
  process.stdout.write(`TEST_USER_ID=${testUserId}\n`);

  const sessionResult = await authClient.getSession();
  const sessionToken = sessionResult.data?.session?.token;
  if (typeof sessionToken !== "string" || sessionToken.length === 0) {
    throw new Error("Managed Auth did not return a session JWT.");
  }

  const { payload: sessionClaims, protectedHeader: sessionHeader } = await verifyJwt(
    sessionToken,
    { issuer: authOrigin, audience: authOrigin },
    "Managed Auth session JWT",
  );
  if (sessionClaims.sub !== testUserId) {
    throw new Error("Managed Auth session JWT subject does not match the test user.");
  }

  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorizeUrl = new URL(`${authBaseUrl}/oauth2/authorize`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("scope", "openid offline_access");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("code_challenge", challenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("resource", resource);

  const authorizeResponse = await fetch(authorizeUrl, {
    redirect: "manual",
    headers: {
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
  });
  let authorizeLocation = authorizeResponse.headers.get("location");
  if (!authorizeLocation) {
    const contentType = authorizeResponse.headers.get("content-type") ?? "unknown";
    const responseText = await authorizeResponse.text();
    let responseBody;
    try { responseBody = JSON.parse(responseText); } catch {}
    authorizeLocation = responseBody?.url ?? responseBody?.redirectUrl ?? null;
    if (!authorizeLocation) {
      const bodyKeys = responseBody && typeof responseBody === "object" ? Object.keys(responseBody).join(",") : "not-json";
      throw new Error(`OAuth authorize endpoint returned HTTP ${authorizeResponse.status} without a redirect (content-type: ${contentType}; body keys: ${bodyKeys}; bytes: ${responseText.length}).`);
    }
  } else if (authorizeResponse.status < 300 || authorizeResponse.status >= 400) {
    throw new Error(`OAuth authorize endpoint returned unexpected HTTP ${authorizeResponse.status} with a Location header.`);
  }

  const loginPageUrl = new URL(authorizeLocation, authBaseUrl);
  const loginQuery = loginPageUrl.search.slice(1);
  if (!loginQuery) throw new Error("OAuth authorization redirect did not include its signed request query.");

  let consentPageUrl = loginPageUrl;
  const loginPagePath = loginPageUrl.pathname.replace(/\/+$/, "");
  if (loginPagePath === "/auth/sign-in") {
    const continueResponse = await fetch(`${authBaseUrl}/oauth2/continue`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: pageOrigin,
      },
      body: JSON.stringify({ selected: true, oauth_query: loginQuery }),
    });
    const continuation = await jsonResponse(continueResponse, "OAuth continuation");
    if (typeof continuation.url !== "string") {
      throw new Error("OAuth continuation did not return a consent URL.");
    }
    consentPageUrl = new URL(continuation.url, authBaseUrl);
  } else if (loginPagePath !== "/auth/consent") {
    throw new Error(`OAuth authorization redirected to an unexpected page: ${loginPageUrl.pathname}`);
  }

  const consentQuery = consentPageUrl.search.slice(1);
  if (!consentQuery) throw new Error("OAuth consent URL did not include its signed request query.");

  const consentResponse = await fetch(`${authBaseUrl}/oauth2/consent`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: pageOrigin,
    },
    body: JSON.stringify({ accept: true, oauth_query: consentQuery }),
  });
  const consent = await jsonResponse(consentResponse, "OAuth consent");
  if (typeof consent.url !== "string") {
    throw new Error("OAuth consent did not return the registered redirect URL.");
  }

  const callbackUrl = new URL(consent.url);
  const code = callbackUrl.searchParams.get("code");
  const returnedState = callbackUrl.searchParams.get("state");
  if (!code || returnedState !== state || callbackUrl.origin + callbackUrl.pathname !== redirectUri) {
    throw new Error("OAuth consent returned an invalid callback, authorization code, or state.");
  }

  const tokenBody = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    resource,
  });
  const tokenResponse = await fetch(`${authBaseUrl}/oauth2/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: pageOrigin,
    },
    body: tokenBody,
  });
  const tokenResult = await jsonResponse(tokenResponse, "OAuth token exchange");
  if (typeof tokenResult.access_token !== "string") {
    throw new Error("OAuth token endpoint did not return an access token.");
  }

  const { payload: accessClaims, protectedHeader: accessHeader } = await verifyJwt(
    tokenResult.access_token,
    {
      issuer: authBaseUrl,
      audience: resource,
      requiredClaims: ["iss", "aud", "sub", "exp", "iat", "jti", "client_id"],
    },
    "OAuth resource access token",
  );
  if (accessHeader.typ !== "at+jwt") {
    throw new Error("Neon OAuth access token must use the RFC 9068 at+jwt type.");
  }

  const accessAudiences = Array.isArray(accessClaims.aud) ? accessClaims.aud : [accessClaims.aud];
  if (!accessAudiences.includes(resource)) {
    throw new Error("OAuth access token is not scoped to the requested resource.");
  }
  if (accessClaims.client_id !== clientId) {
    throw new Error("OAuth access token client_id does not match the registered public client.");
  }
  if (accessClaims.sub !== testUserId) {
    throw new Error("OAuth access token subject does not match the authenticated user.");
  }

  let sessionAcceptedAsOAuth = false;
  try {
    await jwtVerify(sessionToken, jwks, {
      algorithms: ["EdDSA"],
      issuer: authBaseUrl,
      audience: resource,
    });
    sessionAcceptedAsOAuth = true;
  } catch {}
  if (sessionAcceptedAsOAuth) {
    throw new Error("A Managed Auth session JWT was incorrectly accepted as an OAuth resource token.");
  }

  let oauthAcceptedAsSession = false;
  try {
    await jwtVerify(tokenResult.access_token, jwks, {
      algorithms: ["EdDSA"],
      issuer: authOrigin,
      audience: authOrigin,
    });
    oauthAcceptedAsSession = true;
  } catch {}
  if (oauthAcceptedAsSession) {
    throw new Error("An OAuth resource token was incorrectly accepted as a Managed Auth session JWT.");
  }

  process.stdout.write(JSON.stringify({
    result: "passed",
    session: {
      algorithm: sessionHeader.alg,
      issuer: sessionClaims.iss,
      audience: sessionClaims.aud,
      subjectMatchesTestUser: sessionClaims.sub === testUserId,
      expiresAt: sessionClaims.exp,
    },
    oauth: {
      algorithm: accessHeader.alg,
      type: accessHeader.typ ?? null,
      hasIssuedAt: typeof accessClaims.iat === "number",
      hasJwtId: typeof accessClaims.jti === "string" && accessClaims.jti.length > 0,
      issuer: accessClaims.iss,
      audience: accessClaims.aud,
      clientId: accessClaims.client_id,
      scope: accessClaims.scope ?? null,
      subjectMatchesTestUser: accessClaims.sub === testUserId,
      expiresAt: accessClaims.exp,
      tokenType: tokenResult.token_type ?? null,
      expiresIn: tokenResult.expires_in ?? null,
      refreshTokenIssued: typeof tokenResult.refresh_token === "string",
    },
    crossProfileRejection: {
      sessionTokenRejectedByOAuthProfile: true,
      oauthTokenRejectedBySessionProfile: true,
    },
  }, null, 2) + "\n");
} catch (error) {
  if (testUserId) process.stdout.write(`TEST_USER_ID=${testUserId}\n`);
  throw error;
}
