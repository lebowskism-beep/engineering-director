"use client";

import { useState, type FormEvent } from "react";
import { authClient } from "../../lib/auth/client";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const result = await authClient.requestPasswordReset({
        email: email.trim(),
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (result.error) {
        setError("We could not send a reset link right now. Please try again later.");
      } else {
        setSent(true);
      }
    } catch {
      setError("We could not send a reset link right now. Please try again later.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="brand-mark"><img className="brand-symbol" src="/apprentice-mark.svg" alt="" /></div>
        <p className="eyebrow">ACCOUNT RECOVERY</p>
        <h1>Reset your password.</h1>
        {sent ? (
          <>
            <p className="muted" role="status">If an account exists for that email address, a password reset link will be sent. Check your inbox, including spam.</p>
            <a className="primary-button full-width" href="/">Return to sign in</a>
          </>
        ) : (
          <>
            <p className="muted">Enter the email address associated with your Apprentice account.</p>
            <form onSubmit={submit} className="stack-form">
              <label>
                Email
                <input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} placeholder="you@example.com" />
              </label>
              {error && <p className="form-error" role="alert">{error}</p>}
              <button className="primary-button full-width" disabled={pending} type="submit">
                {pending ? "Sending…" : "Send reset link"}
              </button>
            </form>
            <p className="auth-footnote"><a href="/">Back to sign in</a></p>
          </>
        )}
      </section>
    </main>
  );
}
