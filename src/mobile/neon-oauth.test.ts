import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createNeonMobileAuthClient,
  type MobileAuthorizationResult,
  type MobileOAuthCrypto,
  type MobileSecureTokenStore,
} from "./neon-oauth.js";

const authBaseUrl = "https://auth.example.test/neondb/auth";
const resource = "https://api.example.test";
const redirectUri = "https://login.example.test/oauth/callback";
const pageOrigin = "https://login.example.test";
const appCallbackUri = "engineeringdirector://oauth/callback";
const clientId = "public-preview-client";

afterEach(() => {
  vi.useRealTimers();
});

function createStore(initial: string | null = null) {
  let value = initial;
  const store: MobileSecureTokenStore = {
    getItemAsync: vi.fn(async () => value),
    setItemAsync: vi.fn(async (_key, next) => { value = next; }),
    deleteItemAsync: vi.fn(async () => { value = null; }),
  };
  return { store, read: () => value };
}

function createCrypto(): MobileOAuthCrypto {
  let sequence = 0;
  return {
    randomBase64Url: vi.fn(async () => (++sequence === 1 ? "state_" + "s".repeat(43) : "verifier_" + "v".repeat(43))),
    sha256Base64Url: vi.fn(async () => "c".repeat(43)),
  };
}

function createAuthorizationResult(
  authorizationUrl: string,
  overrides: Partial<MobileAuthorizationResult> = {},
): Promise<MobileAuthorizationResult> {
  const request = new URL(authorizationUrl);
  return Promise.resolve({
    type: "success",
    url: appCallbackUri + "?code=one-time-code&state=" + request.searchParams.get("state"),
    ...overrides,
  });
}

function createOptions(overrides: Record<string, unknown> = {}) {
  const store = createStore();
  const crypto = createCrypto();
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      access_token: "preview-access-token",
      refresh_token: "preview-refresh-token",
      token_type: "Bearer",
      expires_in: 3600,
    }),
  );
  const openAuthorizationSession = vi.fn(async (url: string, _returnUrl: string) => createAuthorizationResult(url));
  const now = vi.fn(() => 1_800_000_000_000);
  const options = {
    authBaseUrl,
    clientId,
    resource,
    redirectUri,
    pageOrigin,
    appCallbackUri,
    secureStore: store.store,
    crypto,
    fetch,
    openAuthorizationSession,
    now,
    ...overrides,
  };
  return {
    options,
    store,
    crypto,
    fetch: options.fetch as typeof globalThis.fetch,
    openAuthorizationSession,
    now,
  };
}

describe("native Neon OAuth PKCE client", () => {
  it("performs authorization-code + PKCE and stores the token pair securely", async () => {
    const context = createOptions();
    const auth = createNeonMobileAuthClient(context.options);

    await auth.signIn();

    expect(context.openAuthorizationSession).toHaveBeenCalledOnce();
    const [authorizationUrl, returnUrl] = context.openAuthorizationSession.mock.calls[0]!;
    const request = new URL(authorizationUrl);
    expect(returnUrl).toBe(appCallbackUri);
    expect(request.origin + request.pathname).toBe(authBaseUrl + "/oauth2/authorize");
    expect(request.searchParams.get("response_type")).toBe("code");
    expect(request.searchParams.get("client_id")).toBe(clientId);
    expect(request.searchParams.get("redirect_uri")).toBe(redirectUri);
    expect(request.searchParams.get("resource")).toBe(resource);
    expect(request.searchParams.get("code_challenge_method")).toBe("S256");
    expect(request.searchParams.get("code_challenge")).toBe("c".repeat(43));

    expect(context.fetch).toHaveBeenCalledOnce();
    const [url, init] = (context.fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe(authBaseUrl + "/oauth2/token");
    expect(new Headers(init?.headers).get("origin")).toBe(pageOrigin);
    const body = new URLSearchParams(String(init?.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("client_id")).toBe(clientId);
    expect(body.get("code")).toBe("one-time-code");
    expect(body.get("code_verifier")).toBe("verifier_" + "v".repeat(43));
    expect(body.get("redirect_uri")).toBe(redirectUri);
    expect(body.get("resource")).toBe(resource);

    expect(await auth.hasSession()).toBe(true);
    expect(await auth.getAccessToken()).toBe("preview-access-token");
    const saved = JSON.parse(context.store.read() ?? "{}");
    expect(saved).toMatchObject({
      version: 1,
      accessToken: "preview-access-token",
      refreshToken: "preview-refresh-token",
      expiresAt: 1_800_003_600_000,
    });
  });

  it("restores a saved session when the auth client is recreated", async () => {
    const first = createOptions();
    const firstClient = createNeonMobileAuthClient(first.options);
    await firstClient.signIn();

    const second = createOptions({
      secureStore: first.store.store,
      fetch: vi.fn<typeof globalThis.fetch>(),
    });
    const returningClient = createNeonMobileAuthClient(second.options);

    await expect(returningClient.hasSession()).resolves.toBe(true);
    await expect(returningClient.getAccessToken()).resolves.toBe("preview-access-token");
    expect(second.fetch).not.toHaveBeenCalled();
  });

  it("rejects a callback with mismatched state before exchanging a code", async () => {
    const context = createOptions({
      openAuthorizationSession: vi.fn(async () => ({
        type: "success" as const,
        url: appCallbackUri + "?code=one-time-code&state=attacker-state",
      })),
    });
    const auth = createNeonMobileAuthClient(context.options);

    await expect(auth.signIn()).rejects.toThrow("state did not match");
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it("rejects a registered native callback URI with a port", () => {
    const context = createOptions({
      appCallbackUri: "engineeringdirector://oauth:444/callback",
    });

    expect(() => createNeonMobileAuthClient(context.options)).toThrow(
      "must use engineeringdirector://oauth/callback",
    );
  });

  it("rejects a callback with an unexpected port or userinfo", async () => {
    const context = createOptions({
      openAuthorizationSession: vi.fn(async () => ({
        type: "success" as const,
        url: "engineeringdirector://oauth:444/callback?code=code&state=state_" + "s".repeat(43),
      })),
    });
    const auth = createNeonMobileAuthClient(context.options);

    await expect(auth.signIn()).rejects.toThrow("did not match the registered app URI");
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it("rejects a callback from a different deep-link destination", async () => {
    const context = createOptions({
      openAuthorizationSession: vi.fn(async () => ({
        type: "success" as const,
        url: "otherapp://oauth/callback?code=code&state=state_sssssssssssssssssssssssssssssssssssssssssss",
      })),
    });
    const auth = createNeonMobileAuthClient(context.options);

    await expect(auth.signIn()).rejects.toThrow("did not match the registered app URI");
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it("rejects an unexpected authorization issuer", async () => {
    const context = createOptions({
      openAuthorizationSession: vi.fn(async () => ({
        type: "success" as const,
        url: appCallbackUri + "?code=code&state=state_" + "s".repeat(43) + "&iss=https%3A%2F%2Fattacker.example.test",
      })),
    });
    const auth = createNeonMobileAuthClient(context.options);

    await expect(auth.signIn()).rejects.toThrow("unexpected issuer");
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it("refreshes an expired access token and persists a rotated refresh token", async () => {
    const store = createStore(JSON.stringify({
      version: 1,
      accessToken: "expired-access-token",
      refreshToken: "old-refresh-token",
      expiresAt: 1_799_999_000_000,
    }));
    const context = createOptions({
      secureStore: store.store,
      fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        Response.json({
          access_token: "refreshed-access-token",
          refresh_token: "rotated-refresh-token",
          token_type: "Bearer",
          expires_in: 1800,
        }),
      ),
    });
    const auth = createNeonMobileAuthClient(context.options);

    await expect(auth.getAccessToken()).resolves.toBe("refreshed-access-token");
    const [url, init] = (context.fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe(authBaseUrl + "/oauth2/token");
    const body = new URLSearchParams(String(init?.body));
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("old-refresh-token");
    expect(body.get("resource")).toBe(resource);
    expect(JSON.parse(store.read() ?? "{}")).toMatchObject({
      accessToken: "refreshed-access-token",
      refreshToken: "rotated-refresh-token",
      expiresAt: 1_800_001_800_000,
    });
  });

  it("coalesces simultaneous refresh requests into one token exchange", async () => {
    let resolveResponse!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => { resolveResponse = resolve; });
    const store = createStore(JSON.stringify({
      version: 1,
      accessToken: "expired-access-token",
      refreshToken: "refresh-token",
      expiresAt: 1_799_999_000_000,
    }));
    const context = createOptions({
      secureStore: store.store,
      fetch: vi.fn<typeof globalThis.fetch>().mockReturnValue(response),
    });
    const auth = createNeonMobileAuthClient(context.options);

    const first = auth.getAccessToken();
    const second = auth.getAccessToken();
    resolveResponse(Response.json({
      access_token: "shared-refreshed-token",
      refresh_token: "new-refresh-token",
      token_type: "Bearer",
      expires_in: 3600,
    }));

    await expect(Promise.all([first, second])).resolves.toEqual([
      "shared-refreshed-token",
      "shared-refreshed-token",
    ]);
    expect(context.fetch).toHaveBeenCalledOnce();
  });

  it("preserves the refresh token when a temporary network error occurs", async () => {
    const store = createStore(JSON.stringify({
      version: 1,
      accessToken: "expired-access-token",
      refreshToken: "still-valid-refresh-token",
      expiresAt: 1_799_999_000_000,
    }));
    const context = createOptions({
      secureStore: store.store,
      fetch: vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("network offline")),
    });
    const auth = createNeonMobileAuthClient(context.options);

    await expect(auth.getAccessToken()).rejects.toThrow("Check the connection");
    expect(JSON.parse(store.read() ?? "{}").refreshToken).toBe("still-valid-refresh-token");
    expect(store.store.deleteItemAsync).not.toHaveBeenCalled();
  });

  it("clears the local session when the provider rejects the refresh token", async () => {
    const store = createStore(JSON.stringify({
      version: 1,
      accessToken: "expired-access-token",
      refreshToken: "revoked-refresh-token",
      expiresAt: 1_799_999_000_000,
    }));
    const context = createOptions({
      secureStore: store.store,
      fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        Response.json({ error: "invalid_grant" }, { status: 400 }),
      ),
    });
    const auth = createNeonMobileAuthClient(context.options);

    await expect(auth.getAccessToken()).resolves.toBeNull();
    expect(store.read()).toBeNull();
    expect(store.store.deleteItemAsync).toHaveBeenCalledOnce();
  });

  it("fails closed when a token response has no refresh token", async () => {
    const context = createOptions({
      fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        Response.json({
          access_token: "access-token",
          token_type: "Bearer",
          expires_in: 3600,
        }),
      ),
    });
    const auth = createNeonMobileAuthClient(context.options);

    await expect(auth.signIn()).rejects.toThrow("did not issue a refresh token");
    expect(await auth.hasSession()).toBe(false);
  });

  it("clears the locally stored session on sign-out", async () => {
    const context = createOptions();
    const auth = createNeonMobileAuthClient(context.options);
    await auth.signIn();

    await auth.signOut();

    expect(await auth.hasSession()).toBe(false);
    expect(context.store.read()).toBeNull();
  });

  it("requires HTTPS for the provider, resource, callback, and trusted page origin", () => {
    const context = createOptions();
    expect(() => createNeonMobileAuthClient({
      ...context.options,
      authBaseUrl: "http://auth.example.test/neondb/auth",
    })).toThrow("clean HTTPS");
    expect(() => createNeonMobileAuthClient({
      ...context.options,
      resource: "http://api.example.test",
    })).toThrow("clean HTTPS");
    expect(() => createNeonMobileAuthClient({
      ...context.options,
      redirectUri: "http://login.example.test/callback",
    })).toThrow("clean HTTPS");
    expect(() => createNeonMobileAuthClient({
      ...context.options,
      pageOrigin: "http://login.example.test",
    })).toThrow("clean HTTPS");
  });

  it("does not restore a refreshed session when sign-out races an in-flight refresh", async () => {
    let resolveResponse!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => { resolveResponse = resolve; });
    const store = createStore(JSON.stringify({
      version: 1,
      accessToken: "expired-access-token",
      refreshToken: "refresh-token",
      expiresAt: 1_799_999_000_000,
    }));
    const context = createOptions({
      secureStore: store.store,
      fetch: vi.fn<typeof globalThis.fetch>().mockReturnValue(response),
    });
    const auth = createNeonMobileAuthClient(context.options);

    const pendingToken = auth.getAccessToken();
    await vi.waitFor(() => expect(context.fetch).toHaveBeenCalledOnce());
    await auth.signOut();
    resolveResponse(Response.json({
      access_token: "late-refreshed-token",
      refresh_token: "late-rotated-token",
      token_type: "Bearer",
      expires_in: 3600,
    }));

    await expect(pendingToken).resolves.toBeNull();
    expect(store.read()).toBeNull();
    await expect(auth.getAccessToken()).resolves.toBeNull();
    expect(await auth.hasSession()).toBe(false);
  });

  it("does not cache a secure-store read that completes after sign-out", async () => {
    let resolveRead!: (value: string | null) => void;
    const read = new Promise<string | null>((resolve) => { resolveRead = resolve; });
    const store = createStore();
    const secureStore: MobileSecureTokenStore = {
      getItemAsync: vi.fn(() => read),
      setItemAsync: store.store.setItemAsync,
      deleteItemAsync: store.store.deleteItemAsync,
    };
    const context = createOptions({ secureStore });
    const auth = createNeonMobileAuthClient(context.options);

    const pendingSession = auth.hasSession();
    const pendingSignOut = auth.signOut();
    resolveRead(JSON.stringify({
      version: 1,
      accessToken: "stale-access-token",
      refreshToken: "stale-refresh-token",
      expiresAt: 1_800_003_600_000,
    }));
    await pendingSignOut;

    await expect(pendingSession).resolves.toBe(false);
    await expect(auth.hasSession()).resolves.toBe(false);
    expect(store.read()).toBeNull();
  });


  it("keeps sign-out deletion ordered before a later sign-in save", async () => {
    let resolveDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => { resolveDelete = resolve; });
    const store = createStore();
    const secureStore: MobileSecureTokenStore = {
      getItemAsync: store.store.getItemAsync,
      setItemAsync: store.store.setItemAsync,
      deleteItemAsync: vi.fn(async (key) => {
        await deleteGate;
        await store.store.deleteItemAsync(key);
      }),
    };
    const context = createOptions({
      secureStore,
      fetch: vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
        access_token: "preview-access-token",
        refresh_token: "preview-refresh-token",
        token_type: "Bearer",
        expires_in: 3600,
      })),
    });
    const auth = createNeonMobileAuthClient(context.options);
    await auth.signIn();

    const pendingSignOut = auth.signOut();
    const pendingSignIn = auth.signIn();
    await vi.waitFor(() => expect(secureStore.deleteItemAsync).toHaveBeenCalledOnce());
    resolveDelete();
    await Promise.all([pendingSignOut, pendingSignIn]);

    expect(JSON.parse(store.read() ?? "{}")).toMatchObject({
      accessToken: "preview-access-token",
      refreshToken: "preview-refresh-token",
    });
    await expect(auth.getAccessToken()).resolves.toBe("preview-access-token");
  });

  it("aborts a stalled token request and allows a fresh retry", async () => {
    vi.useFakeTimers();
    const store = createStore(JSON.stringify({
      version: 1,
      accessToken: "expired-access-token",
      refreshToken: "refresh-token",
      expiresAt: 1_799_999_000_000,
    }));
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>(() => {}));
    const context = createOptions({ secureStore: store.store, fetch });
    const auth = createNeonMobileAuthClient(context.options);

    const first = auth.getAccessToken();
    const firstRejection = expect(first).rejects.toThrow("Unable to refresh the sign-in session");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(15_000);
    await firstRejection;
    expect(fetch).toHaveBeenCalledOnce();
    const firstSignal = (fetch.mock.calls[0]?.[1]?.signal) as AbortSignal;
    expect(firstSignal.aborted).toBe(true);

    const second = auth.getAccessToken();
    const secondRejection = expect(second).rejects.toThrow("Unable to refresh the sign-in session");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(15_000);
    await secondRejection;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(((fetch.mock.calls[1]?.[1]?.signal) as AbortSignal).aborted).toBe(true);
  });

});
