"use client";

import { useEffect, useState } from "react";
import { authClient } from "../../../lib/auth/client";
import { getRedirectDestination } from "../../../lib/auth/oauth";

type PublicClient = {
  name?: string;
  client_name?: string;
  redirect_uris?: string[];
};

export default function OAuthConsentPage() {
  const [client, setClient] = useState<PublicClient | null>(null);
  const [scope, setScope] = useState("");
  const [resource, setResource] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadRequest() {
      const params = new URLSearchParams(window.location.search);
      const clientId = params.get("client_id");
      if (!clientId) {
        setError("This authorization request is missing its client identifier.");
        return;
      }
      setScope(params.get("scope") ?? "");
      setResource(params.get("resource") ?? "");
      try {
        const result = await authClient.oauth2.publicClient({ query: { client_id: clientId } });
        if (!active) return;
        if (result.error || !result.data) {
          setError("Unable to verify the requesting application.");
          return;
        }
        setClient(result.data as PublicClient);
      } catch {
        if (active) setError("Unable to load authorization details. Please try again.");
      }
    }
    void loadRequest();
    return () => {
      active = false;
    };
  }, []);

  async function decide(accept: boolean) {
    setBusy(true);
    setError(null);
    try {
      const result = await authClient.oauth2.consent({ accept });
      if (result.error) setError(result.error.message || "Unable to submit your decision.");
      // The Neon SDK navigates on success. Do not add a second redirect here.
    } catch {
      setError("Unable to submit your decision. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const clientName = client?.name ?? client?.client_name ?? "An application";

  return (
    <main className="oauth-page">
      <section className="oauth-card" aria-labelledby="consent-title">
        <div className="brand-mark"><img className="brand-symbol" src="/apprentice-mark.svg" alt="" /></div>
        <p className="eyebrow">APPRENTICE</p>
        <h1 id="consent-title">Authorize access?</h1>
        {error ? (
          <p className="oauth-error" role="alert">{error}</p>
        ) : client ? (
          <>
            <p className="muted"><strong>{clientName}</strong> is requesting permission to access your account.</p>
            <div className="oauth-details">
              <div><span>Requested permissions</span><strong>{scope || "Not specified"}</strong></div>
              <div><span>Protected resource</span><strong>{resource || "Not specified"}</strong></div>
              <div><span>Redirect destinations</span><strong>{client.redirect_uris?.length ? client.redirect_uris.map(getRedirectDestination).join(", ") : "Managed by the authorization server"}</strong></div>
            </div>
            <p className="muted">Only approve this request if you recognize the application and intended to connect it.</p>
          </>
        ) : (
          <p className="muted">Loading verified application details…</p>
        )}
        <div className="oauth-actions">
          <button className="quiet-button" type="button" disabled={busy || !client} onClick={() => void decide(false)}>Deny</button>
          <button className="primary-button" type="button" disabled={busy || !client} onClick={() => void decide(true)}>{busy ? "Submitting…" : "Allow access"}</button>
        </div>
      </section>
    </main>
  );
}
