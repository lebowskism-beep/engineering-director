export interface MobileSecureTokenStore {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export interface MobileOAuthCrypto {
  /** Return a cryptographically random base64url string with at least 32 bytes of entropy. */
  randomBase64Url(): Promise<string>;
  /** SHA-256 the UTF-8 input and return an unpadded base64url digest. */
  sha256Base64Url(value: string): Promise<string>;
}

export interface MobileAuthorizationResult {
  type: "success" | "cancel" | "dismiss" | "error";
  url?: string;
}

export interface NeonMobileAuthOptions {
  authBaseUrl: string;
  clientId: string;
  resource: string;
  /** Registered HTTPS redirect URI, served by the hosted callback bridge. */
  redirectUri: string;
  /** HTTPS origin trusted by the isolated Neon Preview auth branch. */
  pageOrigin: string;
  /** Native deep link opened by the hosted callback bridge. */
  appCallbackUri: string;
  secureStore: MobileSecureTokenStore;
  crypto: MobileOAuthCrypto;
  fetch: typeof fetch;
  openAuthorizationSession: (
    authorizationUrl: string,
    returnUrl: string,
  ) => Promise<MobileAuthorizationResult>;
  now?: () => number;
}

interface StoredTokenSet {
  version: 1;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface OAuthTokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  token_type?: unknown;
  expires_in?: unknown;
}

class OAuthTokenRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "OAuthTokenRequestError";
  }
}

const TOKEN_STORE_KEY = "engineering-director.oauth-session.v1";
const REFRESH_SKEW_MS = 60_000;

function cleanHttpsUrl(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be an absolute URL.`);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${label} must be a clean HTTPS URL.`);
  }
  return url;
}

function normalizeAuthBaseUrl(value: string): string {
  return cleanHttpsUrl(value, "Neon Auth URL").href.replace(/\/+$/, "");
}

function validateAppCallbackUri(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The native OAuth callback URI is invalid.");
  }
  if (
    url.protocol !== "engineeringdirector:" ||
    url.hostname !== "oauth" ||
    url.port ||
    url.pathname !== "/callback" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("The native OAuth callback must use engineeringdirector://oauth/callback.");
  }
  return value;
}

function isStoredTokenSet(value: unknown): value is StoredTokenSet {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.version === 1 &&
    typeof record.accessToken === "string" &&
    record.accessToken.length > 0 &&
    typeof record.refreshToken === "string" &&
    record.refreshToken.length > 0 &&
    typeof record.expiresAt === "number" &&
    Number.isFinite(record.expiresAt);
}

function readTokenResponse(
  value: unknown,
  previousRefreshToken?: string,
  now: () => number = Date.now,
): StoredTokenSet {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Neon Auth returned an invalid token response.");
  }
  const response = value as OAuthTokenResponse;
  if (
    typeof response.access_token !== "string" ||
    response.access_token.length === 0 ||
    typeof response.token_type !== "string" ||
    response.token_type.toLowerCase() !== "bearer" ||
    typeof response.expires_in !== "number" ||
    !Number.isFinite(response.expires_in) ||
    response.expires_in <= 0
  ) {
    throw new Error("Neon Auth returned an incomplete token response.");
  }
  const refreshToken = typeof response.refresh_token === "string" && response.refresh_token.length > 0
    ? response.refresh_token
    : previousRefreshToken;
  if (!refreshToken) {
    throw new Error("Neon Auth did not issue a refresh token.");
  }
  return {
    version: 1,
    accessToken: response.access_token,
    refreshToken,
    expiresAt: now() + response.expires_in * 1000,
  };
}

function parseStoredTokenSet(value: string | null): StoredTokenSet | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isStoredTokenSet(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function createNeonMobileAuthClient(options: NeonMobileAuthOptions) {
  const authBaseUrl = normalizeAuthBaseUrl(options.authBaseUrl);
  const clientId = options.clientId.trim();
  if (!clientId) throw new Error("A public Neon OAuth client ID is required.");

  const resourceUrl = cleanHttpsUrl(options.resource, "OAuth resource URL");
  const redirectUrl = cleanHttpsUrl(options.redirectUri, "OAuth redirect URI");
  const pageOriginUrl = cleanHttpsUrl(options.pageOrigin, "OAuth page origin");
  if (pageOriginUrl.pathname !== "/" || pageOriginUrl.port || pageOriginUrl.search || pageOriginUrl.hash) {
    throw new Error("The OAuth page origin must contain only an HTTPS origin.");
  }
  const appCallbackUri = validateAppCallbackUri(options.appCallbackUri);
  const now = options.now ?? Date.now;

  let cachedSession: StoredTokenSet | null | undefined;
  let refreshInFlight: Promise<string | null> | null = null;
  let authGeneration = 0;
  let secureStoreQueue: Promise<void> = Promise.resolve();

  function enqueueSecureStore<T>(operation: () => Promise<T>): Promise<T> {
    const result = secureStoreQueue.then(operation);
    secureStoreQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function loadSession(generation = authGeneration): Promise<StoredTokenSet | null> {
    if (generation !== authGeneration) return null;
    if (cachedSession !== undefined) return cachedSession;
    const stored = await enqueueSecureStore(() => options.secureStore.getItemAsync(TOKEN_STORE_KEY));
    if (generation !== authGeneration) return null;
    if (cachedSession === undefined) cachedSession = parseStoredTokenSet(stored);
    return cachedSession;
  }

  async function saveSession(session: StoredTokenSet, generation: number): Promise<boolean> {
    if (generation !== authGeneration) return false;
    const saved = await enqueueSecureStore(async () => {
      if (generation !== authGeneration) return false;
      await options.secureStore.setItemAsync(TOKEN_STORE_KEY, JSON.stringify(session));
      return true;
    });
    if (!saved || generation !== authGeneration) return false;
    cachedSession = session;
    return true;
  }

  async function clearSession(generation: number): Promise<void> {
    if (generation !== authGeneration) return;
    cachedSession = null;
    await enqueueSecureStore(() => options.secureStore.deleteItemAsync(TOKEN_STORE_KEY));
  }

  async function requestTokens(
    body: URLSearchParams,
    previousRefreshToken?: string,
  ): Promise<StoredTokenSet> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        (async () => {
          const result = await options.fetch(`${authBaseUrl}/oauth2/token`, {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              origin: pageOriginUrl.origin,
              accept: "application/json",
            },
            body,
            redirect: "error",
            signal: controller.signal,
          });
          let payload: unknown;
          try {
            payload = await result.json();
          } catch {
            throw new Error("Neon Auth returned an unreadable token response.");
          }
          return { response: result, payload };
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("Neon Auth token request timed out. Check the connection and try again."));
          }, 15_000);
        }),
      ]);
      if (!response.response.ok) {
        const errorCode =
          typeof response.payload === "object" && response.payload !== null && "error" in response.payload &&
          typeof (response.payload as { error?: unknown }).error === "string"
            ? (response.payload as { error: string }).error
            : undefined;
        throw new OAuthTokenRequestError(
          "Neon Auth rejected the token request.",
          response.response.status,
          errorCode,
        );
      }
      return readTokenResponse(response.payload, previousRefreshToken, now);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (!response.ok) {
      const errorCode =
        typeof payload === "object" && payload !== null && "error" in payload &&
        typeof (payload as { error?: unknown }).error === "string"
          ? (payload as { error: string }).error
          : undefined;
      throw new OAuthTokenRequestError(
        "Neon Auth rejected the token request.",
        response.status,
        errorCode,
      );
    }
    return readTokenResponse(payload, previousRefreshToken, now);
  }

  async function refreshAccessToken(): Promise<string | null> {
    if (refreshInFlight) return refreshInFlight;
    const generation = authGeneration;
    let pending!: Promise<string | null>;
    pending = (async () => {
      try {
        const session = await loadSession(generation);
        if (generation !== authGeneration || !session?.refreshToken) return null;
        const body = new URLSearchParams({
          grant_type: "refresh_token",
          client_id: clientId,
          refresh_token: session.refreshToken,
          resource: resourceUrl.href.replace(/\/+$/, ""),
        });
        const refreshed = await requestTokens(body, session.refreshToken);
        if (generation !== authGeneration) return null;
        const saved = await saveSession(refreshed, generation);
        return saved && generation === authGeneration ? refreshed.accessToken : null;
      } catch (error) {
        if (generation !== authGeneration) return null;
        if (error instanceof OAuthTokenRequestError && error.code === "invalid_grant") {
          await clearSession(generation);
          return null;
        }
        throw new Error("Unable to refresh the sign-in session. Check the connection and try again.");
      } finally {
        if (refreshInFlight === pending) refreshInFlight = null;
      }
    })();
    refreshInFlight = pending;
    return pending;
  }

  async function exchangeAuthorizationCode(code: string, verifier: string, generation: number): Promise<string> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUrl.href,
      resource: resourceUrl.href.replace(/\/+$/, ""),
    });
    const tokenSet = await requestTokens(body);
    if (generation !== authGeneration || !(await saveSession(tokenSet, generation))) {
      throw new Error("Sign-in was cancelled because the session changed.");
    }
    return tokenSet.accessToken;
  }

  return {
    /** Starts the hosted Neon sign-in and PKCE authorization-code flow. */
    async signIn(): Promise<void> {
      const generation = ++authGeneration;
      refreshInFlight = null;
      const state = await options.crypto.randomBase64Url();
      const verifier = await options.crypto.randomBase64Url();
      const challenge = await options.crypto.sha256Base64Url(verifier);
      const base64UrlPattern = /^[A-Za-z0-9_-]{43,128}$/;
      if (
        !base64UrlPattern.test(state) ||
        !base64UrlPattern.test(verifier) ||
        !base64UrlPattern.test(challenge)
      ) {
        throw new Error("Secure OAuth randomness is unavailable or below the required entropy.");
      }

      const authorizationUrl = new URL(`${authBaseUrl}/oauth2/authorize`);
      authorizationUrl.searchParams.set("response_type", "code");
      authorizationUrl.searchParams.set("client_id", clientId);
      authorizationUrl.searchParams.set("redirect_uri", redirectUrl.href);
      authorizationUrl.searchParams.set("scope", "openid offline_access");
      authorizationUrl.searchParams.set("state", state);
      authorizationUrl.searchParams.set("code_challenge", challenge);
      authorizationUrl.searchParams.set("code_challenge_method", "S256");
      authorizationUrl.searchParams.set("resource", resourceUrl.href.replace(/\/+$/, ""));

      const result = await options.openAuthorizationSession(
        authorizationUrl.toString(),
        appCallbackUri,
      );
      if (result.type !== "success" || !result.url) {
        throw new Error(result.type === "cancel" || result.type === "dismiss"
          ? "Sign-in was cancelled."
          : "The sign-in flow did not return to Engineering Director.");
      }

      let callback: URL;
      try {
        callback = new URL(result.url);
      } catch {
        throw new Error("The sign-in callback URL is invalid.");
      }
      const expected = new URL(appCallbackUri);
      if (
        callback.protocol !== expected.protocol ||
        callback.hostname !== expected.hostname ||
        callback.port !== expected.port ||
        callback.username ||
        callback.password ||
        callback.pathname !== expected.pathname ||
        callback.hash
      ) {
        throw new Error("The sign-in callback did not match the registered app URI.");
      }
      if (callback.searchParams.get("state") !== state) {
        throw new Error("The sign-in response state did not match this request.");
      }
      const returnedIssuer = callback.searchParams.get("iss");
      if (returnedIssuer && returnedIssuer !== authBaseUrl) {
        throw new Error("The sign-in response came from an unexpected issuer.");
      }
      const oauthError = callback.searchParams.get("error");
      if (oauthError) {
        throw new Error("Neon Auth did not approve the sign-in request.");
      }
      const code = callback.searchParams.get("code");
      if (!code) throw new Error("The sign-in response did not include an authorization code.");

      if (generation !== authGeneration) throw new Error("Sign-in was cancelled because the session changed.");
      await exchangeAuthorizationCode(code, verifier, generation);
    },

    /** Returns a current access token, refreshing it before expiry when needed. */
    async getAccessToken(): Promise<string | null> {
      const generation = authGeneration;
      const session = await loadSession(generation);
      if (generation !== authGeneration || !session) return null;
      if (session.expiresAt > now() + REFRESH_SKEW_MS) return session.accessToken;
      return refreshAccessToken();
    },

    /** Clears local token material. Provider-side revocation is not assumed. */
    async signOut(): Promise<void> {
      const generation = ++authGeneration;
      refreshInFlight = null;
      await clearSession(generation);
    },

    /** Allows callers to restore a session from secure storage during app startup. */
    async hasSession(): Promise<boolean> {
      const generation = authGeneration;
      const session = await loadSession(generation);
      return generation === authGeneration && session !== null;
    },
  };
}
