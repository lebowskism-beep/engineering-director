"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { authClient } from "../../lib/auth/client";

type AxiomRuntimeView = {
  runtimeId: string;
  displayLabel: string;
  runtimeVersion: string | null;
  environment: string | null;
  instanceId: string | null;
  runtimeStatus: "pending" | "active" | "paused" | "revoked";
  lastSeenAt: string | null;
  keyId: string | null;
  fingerprintSha256: string | null;
  keyStatus: "pending" | "active" | "retired" | "revoked" | null;
  challengeId: string | null;
  approvedBySubject: string | null;
  challengeStatus: "pending" | "consumed" | "expired" | "revoked" | null;
  challengeExpiresAt: string | null;
  grantId: string | null;
  capabilities: string[] | null;
  grantStatus: "active" | "revoked" | "expired" | null;
  grantExpiresAt: string | null;
};

type AxiomRuntimeKey = {
  keyId: string;
  fingerprintSha256: string;
  status: "pending" | "active" | "retired" | "revoked";
  createdAt: string;
  retiredAt: string | null;
  revokedAt: string | null;
};

type AxiomPairingChallenge = {
  challengeId: string;
  runtimeId: string;
  tenantId: string;
  workspaceId: string;
  approvedBySubject: string;
  keyId: string;
  challenge: string;
  expiresAt: string | number;
  status?: string;
  fingerprintSha256?: string;
  replayed?: boolean;
};

type ApiPayload = { error?: string; [key: string]: unknown };

async function axiomApiRequest<T extends ApiPayload>(
  path: string,
  tenantId: string,
  init: RequestInit = {},
): Promise<T> {
  const token = await authClient.token();
  if (token.error || !token.data?.token) {
    throw new Error("Your sign-in has expired. Sign in again.");
  }
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token.data.token}`);
  headers.set("x-engineering-director-tenant", tenantId);
  const response = await fetch(path, { ...init, headers, cache: "no-store" });
  const payload = await response.json().catch(() => ({})) as T;
  if (!response.ok) throw new Error(payload.error ?? "The Axiom request could not be completed.");
  return payload;
}

function downloadChallenge(challenge: AxiomPairingChallenge) {
  const blob = new Blob([JSON.stringify(challenge, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `axiom-pairing-${challenge.runtimeId}-${challenge.keyId}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function statusClass(status: string | null | undefined): string {
  if (status === "active") return "local-worker-status local-worker-status-active";
  if (status === "paused" || status === "pending" || status === "expired") return "local-worker-status local-worker-status-paused";
  return "local-worker-status local-worker-status-revoked";
}

export function AxiomRuntimeManager({ tenantId, workspaceId }: { tenantId: string; workspaceId: string }) {
  const endpoint = `/api/workspaces/${encodeURIComponent(workspaceId)}/axiom-runtimes`;
  const [runtimes, setRuntimes] = useState<AxiomRuntimeView[]>([]);
  const [keysByRuntime, setKeysByRuntime] = useState<Record<string, AxiomRuntimeKey[]>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [displayLabel, setDisplayLabel] = useState("Axiom runtime");
  const [registrationKeyId, setRegistrationKeyId] = useState("");
  const [registrationPublicKey, setRegistrationPublicKey] = useState("");
  const [registrationEnvironment, setRegistrationEnvironment] = useState("WSL2");
  const [registrationVersion, setRegistrationVersion] = useState("");
  const [registrationIdempotencyKey, setRegistrationIdempotencyKey] = useState("");

  const [challenge, setChallenge] = useState<AxiomPairingChallenge | null>(null);
  const [signature, setSignature] = useState("");

  const [grantCapabilities, setGrantCapabilities] = useState<string[]>([]);
  const [grantDays, setGrantDays] = useState("7");

  const [rotationRuntimeId, setRotationRuntimeId] = useState("");
  const [rotationKeyId, setRotationKeyId] = useState("");
  const [rotationPublicKey, setRotationPublicKey] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await axiomApiRequest<{ runtimes?: AxiomRuntimeView[] } & ApiPayload>(endpoint, tenantId);
      if (!Array.isArray(result.runtimes)) throw new Error("The Axiom runtime status response was invalid.");
      setRuntimes(result.runtimes);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Axiom runtimes could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [endpoint, tenantId]);

  useEffect(() => { void refresh(); }, [refresh]);

  function clearMessages() {
    setError("");
    setNotice("");
  }

  async function registerRuntime(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearMessages();
    setBusy("register");
    const idempotencyKey = registrationIdempotencyKey || crypto.randomUUID();
    setRegistrationIdempotencyKey(idempotencyKey);
    try {
      const result = await axiomApiRequest<{
        registered?: boolean;
        runtime?: { runtimeId?: string; status?: string };
        pairingChallenge?: AxiomPairingChallenge;
        replayed?: boolean;
      } & ApiPayload>(endpoint, tenantId, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          idempotencyKey,
          displayLabel: displayLabel.trim(),
          environment: registrationEnvironment.trim() || undefined,
          runtimeVersion: registrationVersion.trim() || undefined,
          keyId: registrationKeyId.trim(),
          publicKeyPem: registrationPublicKey.trim(),
        }),
      });
      setRegistrationIdempotencyKey("");
      setRegistrationKeyId("");
      setRegistrationPublicKey("");
      if (result.pairingChallenge?.status === "pending") {
        setChallenge(result.pairingChallenge);
        setSignature("");
        setNotice("Runtime registered. Download the challenge, sign it on the Axiom host, then submit the signature below.");
      } else {
        setNotice("This registration already exists and its pairing challenge is no longer pending.");
      }
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Axiom runtime registration failed.");
    } finally {
      setBusy("");
    }
  }

  async function submitPairingProof(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge) return;
    clearMessages();
    setBusy("pair");
    try {
      await axiomApiRequest(
        `${endpoint}/${encodeURIComponent(challenge.runtimeId)}/pair`,
        tenantId,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ challengeId: challenge.challengeId, signature: signature.trim() }),
        },
      );
      setChallenge(null);
      setSignature("");
      setNotice("Axiom runtime key proved possession and the runtime is paired. Workspace mailbox access is still disabled until you approve a grant.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The Axiom pairing proof was rejected.");
    } finally {
      setBusy("");
    }
  }

  async function resumePendingChallenge(runtime: AxiomRuntimeView) {
    if (!runtime.challengeId) return;
    clearMessages();
    setBusy(`challenge:${runtime.runtimeId}`);
    try {
      const result = await axiomApiRequest<{ pairingChallenge?: AxiomPairingChallenge } & ApiPayload>(
        `${endpoint}/${encodeURIComponent(runtime.runtimeId)}/challenges/${encodeURIComponent(runtime.challengeId)}`,
        tenantId,
      );
      if (!result.pairingChallenge) throw new Error("The pending Axiom challenge response was invalid.");
      setChallenge(result.pairingChallenge);
      setSignature("");
      setNotice("Pending challenge restored. Download it, sign it on the Axiom host, and submit the proof.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The pending Axiom challenge could not be restored.");
    } finally {
      setBusy("");
    }
  }

  async function loadKeys(runtimeId: string) {
    clearMessages();
    setBusy(`keys:${runtimeId}`);
    try {
      const result = await axiomApiRequest<{ keys?: AxiomRuntimeKey[] } & ApiPayload>(
        `${endpoint}/${encodeURIComponent(runtimeId)}/keys`, tenantId,
      );
      if (!Array.isArray(result.keys)) throw new Error("The Axiom key inventory response was invalid.");
      setKeysByRuntime((current) => ({ ...current, [runtimeId]: result.keys! }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Axiom keys could not be loaded.");
    } finally {
      setBusy("");
    }
  }

  async function createRotationChallenge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!rotationRuntimeId) return;
    clearMessages();
    setBusy(`rotate:${rotationRuntimeId}`);
    try {
      const result = await axiomApiRequest<{ rotationChallenge?: AxiomPairingChallenge } & ApiPayload>(
        `${endpoint}/${encodeURIComponent(rotationRuntimeId)}/keys/rotate`,
        tenantId,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ keyId: rotationKeyId.trim(), publicKeyPem: rotationPublicKey.trim() }),
        },
      );
      if (!result.rotationChallenge) throw new Error("The key-rotation challenge response was invalid.");
      setChallenge(result.rotationChallenge);
      setSignature("");
      setRotationKeyId("");
      setRotationPublicKey("");
      setNotice("Rotation challenge created. Sign it with the new private key on the Axiom host, then submit the proof below.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The Axiom key-rotation challenge could not be created.");
    } finally {
      setBusy("");
    }
  }

  async function createGrant(runtimeId: string) {
    if (grantCapabilities.length === 0) return;
    clearMessages();
    setBusy(`grant:${runtimeId}`);
    try {
      const expiresAt = new Date(Date.now() + Number(grantDays) * 24 * 60 * 60 * 1000).toISOString();
      await axiomApiRequest(
        `${endpoint}/${encodeURIComponent(runtimeId)}/grants`,
        tenantId,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ capabilities: grantCapabilities, expiresAt }),
        },
      );
      setGrantCapabilities([]);
      setNotice("Workspace mailbox grant approved. Only the selected capabilities are enabled.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The Axiom workspace grant could not be created.");
    } finally {
      setBusy("");
    }
  }

  async function revokeGrant(runtime: AxiomRuntimeView) {
    if (!runtime.grantId) return;
    if (!window.confirm("Revoke this exact workspace grant? Pending and leased mailbox work under it will be fenced.")) return;
    clearMessages();
    setBusy(`grant-revoke:${runtime.runtimeId}`);
    try {
      await axiomApiRequest(
        `${endpoint}/${encodeURIComponent(runtime.runtimeId)}/grants/${encodeURIComponent(runtime.grantId)}`,
        tenantId,
        { method: "DELETE" },
      );
      setNotice("Workspace grant revoked and mailbox work fenced.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The Axiom workspace grant could not be revoked.");
    } finally {
      setBusy("");
    }
  }

  async function changeRuntimeState(runtime: AxiomRuntimeView, action: "pause" | "resume" | "revoke") {
    if (action === "pause" && !window.confirm("Pause this runtime? All workspace grants will be revoked and pending/leased messages cancelled. Resume requires a new explicit grant.")) return;
    if (action === "revoke" && !window.confirm("Permanently revoke this runtime, all registered keys and every workspace grant? This cannot be undone.")) return;
    clearMessages();
    setBusy(`${action}:${runtime.runtimeId}`);
    try {
      await axiomApiRequest(
        `${endpoint}/${encodeURIComponent(runtime.runtimeId)}/${action}`,
        tenantId,
        action === "revoke"
          ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: "revoke" }) }
          : { method: "POST" },
      );
      setNotice(action === "pause"
        ? "Runtime paused. Grants were revoked; reapprove access after resuming."
        : action === "resume"
          ? "Runtime resumed. No workspace grants were restored."
          : "Runtime permanently revoked. Its keys and grants are no longer usable.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `The Axiom runtime could not be ${action}d.`);
    } finally {
      setBusy("");
    }
  }

  async function retireKey(runtimeId: string, key: AxiomRuntimeKey) {
    if (!window.confirm(`Retire key ${key.keyId}? It will no longer authenticate this runtime.`)) return;
    clearMessages();
    setBusy(`retire:${runtimeId}:${key.keyId}`);
    try {
      await axiomApiRequest(
        `${endpoint}/${encodeURIComponent(runtimeId)}/keys/${encodeURIComponent(key.keyId)}/retire`,
        tenantId,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirm: "retire" }),
        },
      );
      setNotice(`Key ${key.keyId} retired.`);
      await loadKeys(runtimeId);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The Axiom key could not be retired.");
    } finally {
      setBusy("");
    }
  }

  function toggleGrantCapability(capability: string) {
    setGrantCapabilities((current) => current.includes(capability)
      ? current.filter((item) => item !== capability)
      : [...current, capability]);
  }

  return (
    <section className="local-worker-manager axiom-runtime-manager" aria-labelledby="axiom-runtime-manager-title">
      <div className="section-title">
        <div>
          <p className="eyebrow">AXIOM MACHINE IDENTITY</p>
          <h3 id="axiom-runtime-manager-title">Axiom runtimes</h3>
        </div>
        <button className="quiet-button" type="button" onClick={() => void refresh()} disabled={loading}>Refresh</button>
      </div>
      <p className="muted">Register a distinct Axiom runtime identity, pair its host key, and approve only the mailbox capabilities it needs. This does not grant repository, shell, deployment, merge, or production authority.</p>

      <details className="local-worker-pairing" open={runtimes.length === 0}>
        <summary>Register an Axiom host</summary>
        <ol className="local-worker-pairing-steps">
          <li>On the Linux/WSL2 Axiom host, run <code>node scripts/axiom-runtime-operator.mjs keygen --path /absolute/path/axiom-runtime.key</code>.</li>
          <li>Paste only the returned keyId and publicKeyPem below. Never paste or upload the private key.</li>
          <li>Download the pairing challenge, move it to the WSL2 host, and run <code>node scripts/axiom-runtime-operator.mjs sign-pairing --key /absolute/path/axiom-runtime.key --challenge-file /absolute/path/pairing-challenge.json</code>.</li>
          <li>Paste the returned signature below. Pairing alone grants no mailbox access; approve a separate workspace grant afterward.</li>
        </ol>
        <form className="local-worker-pairing-form axiom-runtime-form" onSubmit={(event) => void registerRuntime(event)}>
          <label>Runtime label<input value={displayLabel} onChange={(event) => { setRegistrationIdempotencyKey(""); setDisplayLabel(event.target.value); }} maxLength={80} required /></label>
          <label>Key ID from keygen<input value={registrationKeyId} onChange={(event) => { setRegistrationIdempotencyKey(""); setRegistrationKeyId(event.target.value); }} maxLength={128} required spellCheck={false} /></label>
          <label>Ed25519 publicKeyPem<textarea value={registrationPublicKey} onChange={(event) => { setRegistrationIdempotencyKey(""); setRegistrationPublicKey(event.target.value); }} rows={4} maxLength={512} required spellCheck={false} /></label>
          <div className="axiom-runtime-inline-fields">
            <label>Environment<input value={registrationEnvironment} onChange={(event) => { setRegistrationIdempotencyKey(""); setRegistrationEnvironment(event.target.value); }} maxLength={80} /></label>
            <label>Runtime version<input value={registrationVersion} onChange={(event) => { setRegistrationIdempotencyKey(""); setRegistrationVersion(event.target.value); }} maxLength={80} placeholder="Optional" /></label>
          </div>
          <button className="primary-button compact" type="submit" disabled={busy !== "" || !displayLabel.trim() || !registrationKeyId.trim() || !registrationPublicKey.trim()}>
            {busy === "register" ? "Registering…" : "Register runtime and create challenge"}
          </button>
        </form>
      </details>

      {challenge && (
        <div className="local-worker-challenge axiom-runtime-challenge">
          <div>
            <strong>{challenge.status === "pending" ? "Pairing challenge ready" : "Key-rotation challenge ready"}</strong>
            <small>Runtime {challenge.runtimeId} · key {challenge.keyId} · expires {new Date(challenge.expiresAt).toLocaleString()}</small>
          </div>
          <p className="muted">Download this JSON object unchanged. The host signer validates the scope, expiry and public-key fingerprint before signing.</p>
          <button className="quiet-button" type="button" onClick={() => downloadChallenge(challenge)}>Download challenge JSON</button>
          <form className="local-worker-pairing-form" onSubmit={(event) => void submitPairingProof(event)}>
            <label>Signature returned by the Axiom host signer<textarea value={signature} onChange={(event) => setSignature(event.target.value)} rows={2} maxLength={128} required spellCheck={false} /></label>
            <button className="primary-button compact" type="submit" disabled={busy !== "" || signature.trim().length !== 86}>
              {busy === "pair" ? "Verifying…" : "Verify proof and activate key"}
            </button>
          </form>
        </div>
      )}

      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}

      <div className="axiom-runtime-list">
        <h4>Registered runtimes</h4>
        {loading ? <p className="muted activity-empty">Loading Axiom runtimes…</p> : runtimes.length === 0 ? (
          <p className="muted activity-empty">No Axiom runtime identities have been registered in this workspace.</p>
        ) : runtimes.map((runtime) => {
          const activeGrant = runtime.grantStatus === "active" && runtime.grantExpiresAt !== null &&
            Date.parse(runtime.grantExpiresAt) > Date.now();
          const canGrant = runtime.runtimeStatus === "active" && !activeGrant;
          return (
            <article className="axiom-runtime-card" key={runtime.runtimeId}>
              <div className="axiom-runtime-card-header">
                <div className="local-worker-copy">
                  <strong>{runtime.displayLabel}</strong>
                  <small>{runtime.runtimeId}</small>
                  <small>Key: {runtime.keyId ?? "none"} · Fingerprint: {runtime.fingerprintSha256 ?? "not registered"}</small>
                  <small>Last seen: {runtime.lastSeenAt ? new Date(runtime.lastSeenAt).toLocaleString() : "Never connected"}</small>
                </div>
                <span className={statusClass(runtime.runtimeStatus)}>{runtime.runtimeStatus}</span>
              </div>
              <div className="axiom-runtime-meta">
                <span>Key: {runtime.keyStatus ?? "none"}</span>
                <span>Challenge: {runtime.challengeStatus ?? "none"}</span>
                <span>Grant: {runtime.grantStatus ?? "none"}</span>
              </div>
              <div className="local-worker-actions axiom-runtime-actions">
                {runtime.challengeStatus === "pending" && runtime.challengeId && (
                  <button className="quiet-button" type="button" disabled={busy !== ""} onClick={() => void resumePendingChallenge(runtime)}>
                    {busy === `challenge:${runtime.runtimeId}` ? "Restoring challenge…" : "Resume pending challenge"}
                  </button>
                )}
                {runtime.runtimeStatus === "active" ? (
                  <button className="quiet-button" type="button" disabled={busy !== ""} onClick={() => void changeRuntimeState(runtime, "pause")}>Pause</button>
                ) : runtime.runtimeStatus === "paused" ? (
                  <button className="quiet-button" type="button" disabled={busy !== ""} onClick={() => void changeRuntimeState(runtime, "resume")}>Resume</button>
                ) : null}
                {runtime.runtimeStatus !== "revoked" && (
                  <button className="danger-button" type="button" disabled={busy !== ""} onClick={() => void changeRuntimeState(runtime, "revoke")}>Revoke permanently</button>
                )}
                <button className="quiet-button" type="button" disabled={busy !== ""} onClick={() => void loadKeys(runtime.runtimeId)}>
                  {busy === `keys:${runtime.runtimeId}` ? "Loading keys…" : "View keys"}
                </button>
              </div>

              {activeGrant ? (
                <div className="axiom-runtime-grant">
                  <strong>Workspace grant active</strong>
                  <small>{(runtime.capabilities ?? []).join(", ")} · expires {runtime.grantExpiresAt ? new Date(runtime.grantExpiresAt).toLocaleString() : "unknown"}</small>
                  <button className="danger-button" type="button" disabled={busy !== ""} onClick={() => void revokeGrant(runtime)}>Revoke grant</button>
                </div>
              ) : canGrant ? (
                <div className="axiom-runtime-grant">
                  <strong>Approve mailbox access</strong>
                  <div className="axiom-runtime-capabilities">
                    <label><input type="checkbox" checked={grantCapabilities.includes("message.send")} onChange={() => toggleGrantCapability("message.send")} /> Send messages to Nova</label>
                    <label><input type="checkbox" checked={grantCapabilities.includes("message.receive")} onChange={() => toggleGrantCapability("message.receive")} /> Receive Nova replies</label>
                  </div>
                  <div className="axiom-runtime-inline-fields">
                    <label>Grant duration
                      <select value={grantDays} onChange={(event) => setGrantDays(event.target.value)}>
                        <option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option>
                      </select>
                    </label>
                    <button className="primary-button compact" type="button" disabled={busy !== "" || grantCapabilities.length === 0} onClick={() => void createGrant(runtime.runtimeId)}>
                      {busy === `grant:${runtime.runtimeId}` ? "Approving…" : "Approve selected capabilities"}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="muted axiom-runtime-grant-note">
                  {runtime.runtimeStatus === "paused"
                    ? "Resume the runtime, then explicitly approve a new grant. Existing grants are not restored."
                    : runtime.runtimeStatus === "pending"
                      ? "Complete proof-of-possession pairing before granting mailbox access."
                      : runtime.runtimeStatus === "revoked"
                        ? "This runtime is permanently revoked."
                        : "No active mailbox grant."}
                </p>
              )}

              {keysByRuntime[runtime.runtimeId] && (
                <div className="axiom-runtime-keys">
                  <strong>Registered public keys</strong>
                  {keysByRuntime[runtime.runtimeId].map((key) => (
                    <div className="axiom-runtime-key-row" key={key.keyId}>
                      <span><strong>{key.keyId}</strong><small>{key.fingerprintSha256} · {key.status}{key.retiredAt ? ` · retired ${new Date(key.retiredAt).toLocaleString()}` : ""}</small></span>
                      {key.status === "active" && keysByRuntime[runtime.runtimeId].filter((item) => item.status === "active").length > 1 && (
                        <button className="danger-button" type="button" disabled={busy !== ""} onClick={() => void retireKey(runtime.runtimeId, key)}>Retire key</button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {runtime.runtimeStatus === "active" && (
                <details className="local-worker-pairing axiom-runtime-rotation">
                  <summary>Rotate runtime key</summary>
                  <p className="muted">Generate a new key on the same Axiom host with <code>node scripts/axiom-runtime-operator.mjs keygen --path /absolute/path/axiom-runtime-next.key</code>. The current key remains active until the new key proves possession and you explicitly retire a key.</p>
                  <form className="local-worker-pairing-form" onSubmit={(event) => {
                    setRotationRuntimeId(runtime.runtimeId);
                    void createRotationChallenge(event);
                  }}>
                    <label>New key ID<input value={rotationRuntimeId === runtime.runtimeId ? rotationKeyId : ""} onChange={(event) => { if (rotationRuntimeId !== runtime.runtimeId) setRotationPublicKey(""); setRotationRuntimeId(runtime.runtimeId); setRotationKeyId(event.target.value); }} required maxLength={128} /></label>
                    <label>New Ed25519 publicKeyPem<textarea value={rotationRuntimeId === runtime.runtimeId ? rotationPublicKey : ""} onChange={(event) => { if (rotationRuntimeId !== runtime.runtimeId) setRotationKeyId(""); setRotationRuntimeId(runtime.runtimeId); setRotationPublicKey(event.target.value); }} required rows={3} maxLength={512} spellCheck={false} /></label>
                    <button className="quiet-button" type="submit" disabled={busy !== "" || rotationRuntimeId !== runtime.runtimeId || !rotationKeyId.trim() || !rotationPublicKey.trim()}>
                      {busy === `rotate:${runtime.runtimeId}` ? "Creating challenge…" : "Create rotation challenge"}
                    </button>
                  </form>
                </details>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
