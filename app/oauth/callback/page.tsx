"use client";

import { useEffect, useState } from "react";
import { buildNativeOAuthCallback } from "../../../lib/auth/native-callback.js";

export default function OAuthCallbackPage() {
  const [appUrl, setAppUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const destination = buildNativeOAuthCallback(window.location.search);
    if (!destination) {
      setError("The authorization response is incomplete or invalid. Return to Apprentice and try again.");
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }

    setAppUrl(destination);
    // Remove the authorization code from browser history before opening the app.
    window.history.replaceState({}, "", window.location.pathname);
    window.location.replace(destination);
  }, []);

  return (
    <main className="oauth-page">
      <section className="oauth-card callback-status">
        <div className="brand-mark"><img className="brand-symbol" src="/apprentice-mark.svg" alt="" /></div>
        <p className="eyebrow">APPRENTICE</p>
        <h1>{error ? "Authorization could not continue" : "Returning to the app…"}</h1>
        {error ? <p className="oauth-error" role="alert">{error}</p> : (
          <>
            <p className="muted">Your authorization response is being handed back to the native app.</p>
            {appUrl && <p><a href={appUrl}>Return to Apprentice</a></p>}
          </>
        )}
      </section>
    </main>
  );
}
