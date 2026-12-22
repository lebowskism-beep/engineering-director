"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { authClient } from "../../../lib/auth/client";

export default function OAuthSignInPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const resumed = useRef(false);

  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    let active = true;

    async function resumeExistingSession() {
      try {
        const { data } = await authClient.getSession();
        if (!active || !data?.user) return;
        const result = await authClient.oauth2.continue({ selected: true });
        if (active && result.error) {
          setError("This sign-in request expired. Return to the app and try again.");
        }
      } catch {
        if (active) setError("Unable to resume this sign-in request. Please try again.");
      }
    }

    void resumeExistingSession();
    return () => {
      active = false;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const result = await authClient.signIn.email({ email: email.trim(), password });
      if (result.error) {
        setError(result.error.message || "Sign-in failed. Check your credentials.");
        return;
      }
      // Neon Auth handles the OAuth continuation when oauth_query is present.
      // Do not perform a second navigation when the SDK reports a redirect.
      if (!result.data?.redirect) {
        const continuation = await authClient.oauth2.continue({ selected: true });
        if (continuation.error) {
          setError("Your sign-in succeeded, but this authorization request expired. Return to the app and try again.");
        }
      }
    } catch {
      setError("Unable to sign in right now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="oauth-page">
      <section className="oauth-card" aria-labelledby="oauth-title">
        <p className="eyebrow">ENGINEERING DIRECTOR</p>
        <h1 id="oauth-title">Sign in to continue</h1>
        <p className="muted">Sign in to your account to continue authorizing the connected application.</p>
        <form className="oauth-form" onSubmit={submit}>
          <label>
            Email
            <input autoComplete="email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
          </label>
          <label>
            Password
            <input autoComplete="current-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required />
          </label>
          {error && <p className="oauth-error" role="alert">{error}</p>}
          <button className="primary-button" type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="muted oauth-footnote">Need an account? <Link href="/">Create one from Engineering Director.</Link></p>
      </section>
    </main>
  );
}
