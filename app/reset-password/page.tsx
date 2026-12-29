"use client";

import { useEffect, useState, type FormEvent } from "react";
import { authClient } from "../../lib/auth/client";

export default function ResetPasswordPage() {
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setToken(params.get("token") ?? "");
    if (params.get("error")) setError("This password reset link is invalid or expired. Request a new one.");
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!token) {
      setError("This password reset link is invalid or expired. Request a new one.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The passwords do not match.");
      return;
    }
    setPending(true);
    try {
      const result = await authClient.resetPassword({ newPassword: password, token });
      if (result.error) {
        setError("The password could not be reset. The link may have expired; request a new one.");
      } else {
        setComplete(true);
      }
    } catch {
      setError("The password could not be reset. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="brand-mark"><img className="brand-symbol" src="/apprentice-mark.svg" alt="" /></div>
        <p className="eyebrow">ACCOUNT RECOVERY</p>
        <h1>Choose a new password.</h1>
        {complete ? (
          <>
            <p className="muted" role="status">Your password has been reset. Sign in with your new password.</p>
            <a className="primary-button full-width" href="/">Return to sign in</a>
          </>
        ) : (
          <>
            {!token && <p className="muted">Open the reset link from your email. If it has expired, request a new one.</p>}
            <form onSubmit={submit} className="stack-form">
              <label>
                New password
                <input required type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} maxLength={128} placeholder="At least 8 characters" />
              </label>
              <label>
                Confirm new password
                <input required type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={8} maxLength={128} placeholder="Enter the password again" />
              </label>
              {error && <p className="form-error" role="alert">{error}</p>}
              <button className="primary-button full-width" disabled={pending || !token} type="submit">
                {pending ? "Updating…" : "Reset password"}
              </button>
            </form>
            <p className="auth-footnote"><a href="/forgot-password">Request a new reset link</a></p>
          </>
        )}
      </section>
    </main>
  );
}
