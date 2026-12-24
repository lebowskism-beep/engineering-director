"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { authClient } from "../../../lib/auth-client";

type AuthMode = "sign-in" | "sign-up";
type AuthPhase = "account creation" | "session lookup" | "authorization continuation" | "sign-in";

function describeFailure(error: unknown): string {
  if (error instanceof Error) {
    const detail = error.message.trim().slice(0, 180);
    return detail ? `${error.name}: ${detail}` : error.name;
  }
  return "An unexpected non-Error value was thrown.";
}

export default function OAuthSignInPage() {
  const [mode, setMode] = useState<AuthMode>("sign-in");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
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
        if (active && result.error) setError("This sign-in request expired. Return to the app and try again.");
      } catch {
        if (active) setError("Unable to resume this sign-in request. Please try again.");
      }
    }

    void resumeExistingSession();
    return () => { active = false; };
  }, []);

  function switchMode(nextMode: AuthMode) {
    setMode(nextMode);
    setError(null);
    setMessage(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    let phase: AuthPhase = mode === "sign-up" ? "account creation" : "sign-in";
    try {
      if (mode === "sign-up") {
        const result = await authClient.signUp.email({
          email: email.trim(),
          password,
          name: name.trim() || email.trim().split("@")[0] || "Developer",
        });
        if (result.error) {
          setError(result.error.message || "Account creation failed.");
          return;
        }
        phase = "session lookup";
        const session = await authClient.getSession();
        if (session.data?.user) {
          phase = "authorization continuation";
          const continuation = await authClient.oauth2.continue({ selected: true });
          if (continuation.error) setError("Your account was created, but this authorization request expired. Return to the app and try again.");
        } else {
          setPassword("");
          setMessage("Your account was created. Verify your email if required, then sign in here to continue.");
          setMode("sign-in");
        }
        return;
      }

      const result = await authClient.signIn.email({ email: email.trim(), password });
      if (result.error) {
        setError(result.error.message || "Sign-in failed. Check your credentials.");
        return;
      }
      if (!result.data?.redirect) {
        phase = "authorization continuation";
        const continuation = await authClient.oauth2.continue({ selected: true });
        if (continuation.error) setError("Your sign-in succeeded, but this authorization request expired. Return to the app and try again.");
      }
    } catch (caught) {
      const action = mode === "sign-up" ? "Sign-up" : "Sign-in";
      setError(`${action} failed during ${phase}. ${describeFailure(caught)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="oauth-page">
      <section className="oauth-card" aria-labelledby="oauth-title">
        <p className="eyebrow">ENGINEERING DIRECTOR</p>
        <h1 id="oauth-title">{mode === "sign-in" ? "Sign in to continue" : "Create your account"}</h1>
        <p className="muted">Sign in or create an account to continue authorizing the connected application. Returning users are automatically recognized on this browser while their secure session remains valid. Your password is never stored by Engineering Director.</p>
        <div className="auth-tabs" role="tablist" aria-label="Account access">
          <button className={mode === "sign-in" ? "active" : ""} type="button" role="tab" aria-selected={mode === "sign-in"} onClick={() => switchMode("sign-in")}>Sign in</button>
          <button className={mode === "sign-up" ? "active" : ""} type="button" role="tab" aria-selected={mode === "sign-up"} onClick={() => switchMode("sign-up")}>Create account</button>
        </div>
        <form className="oauth-form" onSubmit={submit}>
          {mode === "sign-up" && <label>Name<input autoComplete="name" type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} /></label>}
          <label>Email<input autoComplete="email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} required /></label>
          <label>Password<input autoComplete={mode === "sign-in" ? "current-password" : "new-password"} type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} maxLength={128} required /></label>
          {error && <p className="oauth-error" role="alert">{error}</p>}
          {message && <p className="muted" role="status">{message}</p>}
          <button className="primary-button" type="submit" disabled={busy}>
            {busy ? (mode === "sign-in" ? "Signing in…" : "Creating account…") : mode === "sign-in" ? "Sign in" : "Create account"}
          </button>
        </form>
      </section>
    </main>
  );
}
