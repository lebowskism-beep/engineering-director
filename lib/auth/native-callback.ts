const APP_CALLBACK = "engineeringdirector://oauth/callback";

export function buildNativeOAuthCallback(search: string | URLSearchParams): string | null {
  const incoming = search instanceof URLSearchParams
    ? search
    : new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const state = incoming.get("state");
  const code = incoming.get("code");
  const oauthError = incoming.get("error");

  if (
    !state ||
    state.length > 1024 ||
    (!code && !oauthError) ||
    (code !== null && (code.length === 0 || code.length > 8192)) ||
    (oauthError !== null && !/^[a-zA-Z0-9_.-]{1,128}$/.test(oauthError))
  ) {
    return null;
  }

  const target = new URL(APP_CALLBACK);
  target.searchParams.set("state", state);
  if (code) target.searchParams.set("code", code);
  if (oauthError) target.searchParams.set("error", oauthError);

  const description = incoming.get("error_description");
  if (description) target.searchParams.set("error_description", description.slice(0, 512));

  const issuer = incoming.get("iss");
  if (issuer && issuer.length <= 2048) {
    try {
      const parsedIssuer = new URL(issuer);
      if (parsedIssuer.protocol === "https:" && !parsedIssuer.username && !parsedIssuer.password) {
        target.searchParams.set("iss", parsedIssuer.href);
      }
    } catch {
      // Ignore malformed optional issuer metadata. The native client validates
      // the token issuer independently and never trusts this redirect value.
    }
  }

  return target.toString();
}
