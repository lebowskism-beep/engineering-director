"use client";

import { useEffect, useState } from "react";

const APP_CALLBACK = "engineeringdirector://oauth/callback";
const ALLOWED_PARAMS = ["code", "state", "error", "error_description", "iss"] as const;

export default function OAuthCallbackBridgePage() {
  const [appUrl, setAppUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const incoming = new URLSearchParams(window.location.search);
    const state = incoming.get("state");
    const code = incoming.get("code");
    const oauthError = incoming.get("error");

    if (!state || (!code && !oauthError)) {
      setError("The authorization response is incomplete. Return to Engineering Director and try again.");
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }

    const target = new URL(APP_CALLBACK);
    for (const key of ALLOWED_PARAMS) {
      const value = incoming.get(key);
      if (value) target.searchParams.set(key, value);
    }

    const destination = target.toString();
    setAppUrl(destination);
    // Remove the authorization code from browser history before opening the app.
    window.history.replaceState({}, "", window.location.pathname);
    window.location.replace(destination);
  }, []);

  return (
    <main className="oauth-page">
      <section className="oauth-card callback-status">
        <p className="eyebrow">ENGINEERING DIRECTOR</p>
        <h1>{error ? "Authorization could not continue" : "Returning to the app…"}</h1>
        {error ? <p className="oauth-error" role="alert">{error}</p> : (
          <>
            <p className="muted">Your authorization response is being handed back to the native app.</p>
            {appUrl && <p><a href={appUrl}>Return to Engineering Director</a></p>}
          </>
        )}
      </section>
    </main>
  );
}
