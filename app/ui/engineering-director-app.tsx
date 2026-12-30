"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type UIEvent } from "react";
import { openInteractions } from "eve/events";
import { useEveAgent } from "eve/react";
import type { ClientSessionState, SessionStreamEvent } from "eve/client";
import { buildScreenshotEvidenceMessage } from "../../src/ai/screenshot-input";
import { authClient } from "../../lib/auth/client";
import { AxiomRuntimeManager } from "./axiom-runtime-manager";
import {
  FREE_AGENT_MODELS,
  getAgentModelDisclosure,
  getAgentModelLabel,
  isFreeAgentModel,
  type FreeAgentModelId,
} from "../../src/ai/model-catalog";

type Tenant = {
  tenantId: string;
  name: string;
  role: "owner" | "admin" | "member" | "viewer";
};

type Workspace = {
  tenantId: string;
  workspaceId: string;
  repositoryUrl: string;
  status: "active";
  role: string;
};

type SavedChat = {
  session?: ClientSessionState;
  events?: readonly SessionStreamEvent[];
};

type DurableChatConversation = {
  id: string;
  title: string;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
};

type DurableChatMessage = {
  id: string;
  conversationId: string;
  sequence: number;
  turnId: string;
  role: "user" | "assistant" | "system";
  content: string;
  provenance: Record<string, unknown>;
  createdAt: string;
};

type ScreenshotDraft = {
  id: string;
  name: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  base64: string;
  previewUrl: string;
  byteLength: number;
};
function getLatestModelStartedId(events: readonly SessionStreamEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index] as unknown as { type?: unknown; data?: unknown };
    if (event.type !== "model.started" || typeof event.data !== "object" || event.data === null) continue;
    const modelId = (event.data as { modelId?: unknown }).modelId;
    if (typeof modelId === "string" && modelId.length > 0) return modelId;
  }
  return undefined;
}


async function accessToken(): Promise<string> {
  const result = await authClient.token();
  if (result.error || !result.data?.token) {
    throw new Error("Your sign-in has expired. Sign in again.");
  }
  return result.data.token;
}

async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  tenantId?: string,
): Promise<T> {
  const token = await accessToken();
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  if (tenantId) headers.set("x-engineering-director-tenant", tenantId);
  const response = await fetch(path, { ...init, headers, cache: "no-store" });
  const payload = await response.json().catch(() => ({})) as T & { error?: string; code?: string };
  if (!response.ok) {
    throw new Error(payload.error ?? "The request could not be completed.");
  }
  return payload;
}

function AuthScreen() {
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    setPending(true);
    try {
      const result = mode === "sign-up"
        ? await authClient.signUp.email({ email, password, name: name.trim() || email.split("@")[0] || "Developer" })
        : await authClient.signIn.email({ email, password });
      if (result.error) {
        setError(result.error.message || "Authentication failed.");
      } else if (mode === "sign-up") {
        setMessage("Your account has been created. If email verification is enabled, check your inbox before signing in.");
        setMode("sign-in");
        setPassword("");
      }
    } catch {
      setError("Sign-in is temporarily unavailable. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="brand-mark"><img className="brand-symbol" src="/apprentice-mark.svg" alt="" /></div>
        <p className="eyebrow">AXIOM</p>
        <h1>{mode === "sign-in" ? "Build something real." : "Create your workspace."}</h1>
        <p className="muted">A clear space for questions, ideas, and real project work.</p>
        <p className="auth-footnote">Returning users are signed back in automatically on this browser while their secure session remains valid. Axiom never stores your password.</p>
        <div className="auth-tabs" role="tablist" aria-label="Account access">
          <button className={mode === "sign-in" ? "active" : ""} type="button" onClick={() => { setMode("sign-in"); setError(""); setMessage(""); }}>Sign in</button>
          <button className={mode === "sign-up" ? "active" : ""} type="button" onClick={() => { setMode("sign-up"); setError(""); setMessage(""); }}>Create account</button>
        </div>
        <form onSubmit={submit} className="stack-form">
          {mode === "sign-up" && (
            <label>
              Name
              <input autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} placeholder="Your name" />
            </label>
          )}
          <label>
            Email
            <input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} placeholder="you@example.com" />
          </label>
          <label>
            Password
            <input required type="password" autoComplete={mode === "sign-in" ? "current-password" : "new-password"} value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} maxLength={128} placeholder="At least 8 characters" />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          {message && <p className="form-success" role="status">{message}</p>}
          <button className="primary-button full-width" disabled={pending} type="submit">
            {pending ? "Please wait…" : mode === "sign-in" ? "Sign in" : "Create account"}
          </button>
        </form>
        {mode === "sign-in" && (
          <p className="auth-footnote"><a href="/forgot-password">Forgot password?</a></p>
        )}
        <p className="auth-footnote">Your projects stay isolated by account and workspace. Consequential actions require your approval.</p>
      </section>
    </main>
  );
}

function WorkspaceCreator({
  tenantId,
  onCreated,
  onCancel,
}: {
  tenantId: string;
  onCreated: (workspace: Workspace) => void;
  onCancel?: () => void;
}) {
  const [repository, setRepository] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [requestKey, setRequestKey] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    const stableRequestKey = requestKey || crypto.randomUUID();
    setRequestKey(stableRequestKey);
    try {
      const result = await apiRequest<{ workspace: Workspace }>(
        "/api/workspaces",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": stableRequestKey,
          },
          body: JSON.stringify({ repository }),
        },
        tenantId,
      );
      setRequestKey("");
      onCreated(result.workspace);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Workspace creation failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="workspace-create" onSubmit={submit}>
      <div>
        <p className="eyebrow">NEW PROJECT</p>
        <h2>Connect a GitHub repository</h2>
        <p className="muted">Start with a repository you own or have permission to work on. Creating a workspace does not grant GitHub write access.</p>
      </div>
      <label>
        Repository URL or owner/repository
        <input required value={repository} onChange={(event) => { setRepository(event.target.value); setRequestKey(""); }} maxLength={2048} placeholder="https://github.com/owner/repository" />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="button-row">
        <button className="primary-button" type="submit" disabled={pending}>{pending ? "Creating…" : "Create workspace"}</button>
        {onCancel && <button className="quiet-button" type="button" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function OrganizationCreator({
  onCreated,
  onCancel,
}: {
  onCreated: (tenants: Tenant[], selectedTenantId: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [requestKey, setRequestKey] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    const stableRequestKey = requestKey || crypto.randomUUID();
    setRequestKey(stableRequestKey);
    try {
      const result = await apiRequest<{ tenants: Tenant[]; createdTenantId: string }>(
        "/api/tenants",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": stableRequestKey,
          },
          body: JSON.stringify({ name }),
        },
      );
      onCreated(result.tenants, result.createdTenantId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Organization creation failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="workspace-create organization-create" onSubmit={submit}>
      <div>
        <p className="eyebrow">NEW ORGANIZATION</p>
        <h2>Create an organization</h2>
        <p className="muted">Create a separate space for a team, client, or project group. You will be its owner.</p>
      </div>
      <label>
        Organization name
        <input
          required
          value={name}
          onChange={(event) => { setName(event.target.value); setRequestKey(""); }}
          minLength={1}
          maxLength={160}
          placeholder="Acme Engineering"
        />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="button-row">
        <button className="primary-button" type="submit" disabled={pending}>{pending ? "Creating…" : "Create organization"}</button>
        <button className="quiet-button" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function WorkspaceDashboard({ email }: { email: string }) {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [tenantId, setTenantId] = useState("");
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(false);
  const [showCreator, setShowCreator] = useState(false);
  const [showOrganizationCreator, setShowOrganizationCreator] = useState(false);
  const [error, setError] = useState("");
  const [modelId, setModelId] = useState<FreeAgentModelId | null>(null);
  const [modelSaving, setModelSaving] = useState(false);
  const [modelError, setModelError] = useState("");
  const [activeView, setActiveView] = useState<"home" | "settings">("home");

  useEffect(() => {
    let active = true;
    apiRequest<{ modelId: string | null }>("/api/preferences/model")
      .then((result) => {
        if (!active) return;
        if (isFreeAgentModel(result.modelId)) setModelId(result.modelId);
      })
      .catch((reason) => {
        if (active) setModelError(reason instanceof Error ? reason.message : "Model preference could not be loaded.");
      });
    return () => { active = false; };
  }, []);

  async function updateModelPreference(value: string) {
    if (!isFreeAgentModel(value) || modelSaving) return;
    const previous = modelId;
    setModelId(value);
    setModelSaving(true);
    setModelError("");
    try {
      const result = await apiRequest<{ modelId: FreeAgentModelId }>("/api/preferences/model", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ modelId: value }),
      });
      setModelId(result.modelId);
    } catch (reason) {
      setModelId(previous);
      setModelError(reason instanceof Error ? reason.message : "Model preference could not be saved.");
    } finally {
      setModelSaving(false);
    }
  }

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        let result = await apiRequest<{ tenants: Tenant[] }>("/api/tenants");
        if (result.tenants.length === 0) {
          result = await apiRequest<{ tenants: Tenant[] }>("/api/tenants", { method: "POST" });
        }
        if (!active) return;
        setTenants(result.tenants);
        const savedTenant = window.localStorage.getItem("ed:selected-tenant");
        const nextTenant = result.tenants.some((tenant) => tenant.tenantId === savedTenant)
          ? savedTenant!
          : result.tenants[0]?.tenantId ?? "";
        setTenantId(nextTenant);
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Your organizations could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!tenantId) return;
    window.localStorage.setItem("ed:selected-tenant", tenantId);
    let active = true;
    setLoadingWorkspaces(true);
    setWorkspaceId("");
    setError("");
    apiRequest<{ workspaces: Workspace[] }>("/api/workspaces", {}, tenantId)
      .then((result) => {
        if (!active) return;
        setWorkspaces(result.workspaces);
        const saved = window.localStorage.getItem(`ed:selected-workspace:${tenantId}`);
        const selected = result.workspaces.some((item) => item.workspaceId === saved)
          ? saved!
          : result.workspaces.length === 1 ? result.workspaces[0]!.workspaceId : "";
        setWorkspaceId(selected);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Workspaces could not be loaded.");
      })
      .finally(() => { if (active) setLoadingWorkspaces(false); });
    return () => { active = false; };
  }, [tenantId]);

  const selectedTenant = useMemo(
    () => tenants.find((tenant) => tenant.tenantId === tenantId),
    [tenants, tenantId],
  );

  function selectWorkspace(id: string) {
    setWorkspaceId(id);
    if (tenantId) window.localStorage.setItem(`ed:selected-workspace:${tenantId}`, id);
  }

  async function deleteWorkspace(workspace: Workspace) {
    const repository = workspace.repositoryUrl.replace("https://github.com/", "");
    if (!window.confirm(`Archive workspace "${repository}"? Its saved history and audit records will be retained, but it will no longer be available for new work.`)) return;
    setError("");
    try {
      await apiRequest<{ workspaceId: string; status: "archived" }>(
        `/api/workspaces/${encodeURIComponent(workspace.workspaceId)}`,
        { method: "DELETE" },
        workspace.tenantId,
      );
      setWorkspaces((current) => current.filter((item) => item.workspaceId !== workspace.workspaceId));
      if (workspaceId === workspace.workspaceId) setWorkspaceId("");
      if (window.localStorage.getItem(`ed:selected-workspace:${workspace.tenantId}`) === workspace.workspaceId) {
        window.localStorage.removeItem(`ed:selected-workspace:${workspace.tenantId}`);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Workspace could not be deleted.");
    }
  }

  async function signOut() {
    await authClient.signOut();
    window.localStorage.removeItem("ed:selected-tenant");
  }

  if (loading) return <div className="center-state">Preparing your workspace…</div>;

  return (
    <main className="app-shell">
      <aside className="app-sidebar" aria-label="Primary navigation">
        <a className="sidebar-brand" href="/" aria-label="Axiom home">
          <span className="brand-mark"><svg viewBox="0 0 100 100" aria-hidden="true"><use href="/axiom-visuals.svg#axiom-mark" /></svg></span><span>Axiom</span>
        </a>
        <nav className="sidebar-nav" aria-label="Primary sections">
          <button className={activeView === "home" ? "active" : ""} type="button" onClick={() => setActiveView("home")} aria-current={activeView === "home" ? "page" : undefined}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-6v-7h-4v7H4a1 1 0 0 1-1-1Z" /></svg> Home
          </button>
          <button type="button" onClick={() => { setActiveView("home"); window.requestAnimationFrame(() => window.dispatchEvent(new Event("apprentice:open-history"))); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 5h16v11H8l-4 4Z" /><path d="M8 9h8M8 12h5" /></svg> Chats
          </button>
          <button type="button" onClick={() => { setActiveView("settings"); window.requestAnimationFrame(() => document.getElementById("settings-projects")?.scrollIntoView({ behavior: "smooth", block: "start" })); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3Z" /><path d="M3 6V4h7l2 2" /></svg> Projects
          </button>
          <button type="button" onClick={() => { setActiveView("settings"); window.requestAnimationFrame(() => document.getElementById("settings-tools")?.scrollIntoView({ behavior: "smooth", block: "start" })); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" /></svg> Tools
          </button>
          <a href="/museum" aria-label="Open Axiom Universal Museum"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2 14.5 9.5 22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5Z" /></svg> Museum</a>
          <button className={activeView === "settings" ? "active" : ""} type="button" onClick={() => setActiveView("settings")} aria-current={activeView === "settings" ? "page" : undefined}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1a1.7 1.7 0 0 1-2.4 2.4l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a1.7 1.7 0 0 1-3.4 0v-.2a1.7 1.7 0 0 0-2.9-1.2l-.1.1a1.7 1.7 0 0 1-2.4-2.4l.1-.1a1.7 1.7 0 0 0-1.2-2.9H4a1.7 1.7 0 0 1 0-3.4h.2a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a1.7 1.7 0 0 1 2.4-2.4l.1.1a1.7 1.7 0 0 0 2.9-1.2V2a1.7 1.7 0 0 1 3.4 0v.2a1.7 1.7 0 0 0 2.9 1.2l.1-.1a1.7 1.7 0 0 1 2.4 2.4l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.2a1.7 1.7 0 0 1 0 3.4h-.2a1.7 1.7 0 0 0-1.2 2.9Z" /></svg> Settings
          </button>
        </nav>
        <div className="sidebar-actions">
          <button className="sidebar-new-chat" type="button" disabled={!workspaceId || activeView !== "home"} onClick={() => window.dispatchEvent(new Event("apprentice:new-session"))}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg> New chat</button>
          <div className="sidebar-bottom"><span className="sidebar-status-dot" aria-hidden="true" /><span>{workspaceId ? "Workspace connected" : "No project connected"}</span></div>
        </div>
      </aside>
      <div className="app-main">
        <header className="topbar">
          <div className="topbar-context"><span>Axiom</span><span className="topbar-divider">/</span><span>{activeView === "home" ? "Workspace" : "Settings"}</span></div>
          <div className="account-area">
            <span className="account-email">{email}</span>
            <button className="quiet-button" type="button" onClick={() => void signOut()}>Sign out</button>
          </div>
        </header>
        <section className={activeView === "home" ? "dashboard-wrap home-wrap" : "dashboard-wrap settings-wrap"}>
          {error && <p className="form-error banner-error" role="alert">{error}</p>}
          {activeView === "home" ? (
            <div className="home-workspace">
              <svg className="home-hero-art" viewBox="0 0 1400 430" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><use href="/axiom-visuals.svg#hero" /></svg>
              <div className="hero-celestial-events" aria-hidden="true">
                <span className="hero-meteor hero-meteor-idle" />
                <span className="hero-meteor hero-meteor-shower meteor-one" />
                <span className="hero-meteor hero-meteor-shower meteor-two" />
                <span className="hero-meteor hero-meteor-shower meteor-three" />
                <span className="hero-meteor hero-meteor-shower meteor-four" />
                <span className="hero-meteor hero-meteor-shower meteor-five" />
                <span className="hero-meteor hero-meteor-shower meteor-six" />
                <span className="hero-meteor hero-meteor-shower meteor-seven" />
              </div>
              {modelError && <p className="form-error model-error" role="status">{modelError}</p>}
              {workspaceId ? (
                <AgentChat key={`${tenantId}:${workspaceId}`} tenantId={tenantId} workspaceId={workspaceId} />
              ) : (
                <div className="home-connect-project">
                  <div className="home-connect-icon">✳</div>
                  <h2>Bring a project into Axiom</h2>
                  <p className="muted">Connect a GitHub repository in Settings to give Axiom project context. You can still explore your workspace setup there.</p>
                  <button className="primary-button" type="button" onClick={() => setActiveView("settings")}>Open settings</button>
                </div>
              )}
              <div className="home-capability-grid" aria-label="Things you can do with Axiom">
                <div className="home-capability-card capability-cyan"><span className="capability-icon"><svg viewBox="0 0 100 100" aria-hidden="true"><use href="/axiom-visuals.svg#brain" /></svg></span><span><strong>Research & learn</strong><small>Explore ideas and get clarity</small></span></div>
                <div className="home-capability-card capability-ember"><span className="capability-icon"><svg viewBox="0 0 100 100" aria-hidden="true"><use href="/axiom-visuals.svg#brush" /></svg></span><span><strong>Create & design</strong><small>Make visuals and experiences</small></span></div>
                <div className="home-capability-card capability-violet"><span className="capability-icon"><svg viewBox="0 0 100 100" aria-hidden="true"><use href="/axiom-visuals.svg#cube" /></svg></span><span><strong>Build & develop</strong><small>Turn plans into working products</small></span></div>
                <div className="home-capability-card capability-blue"><span className="capability-icon"><svg viewBox="0 0 100 100" aria-hidden="true"><use href="/axiom-visuals.svg#chart" /></svg></span><span><strong>Analyze & plan</strong><small>Find patterns and next steps</small></span></div>
              </div>
            </div>
          ) : (
            <div className="settings-content">
              <div className="settings-heading">
                <div><p className="eyebrow">YOUR AXIOM WORKSPACE</p><h1>Settings</h1><p className="muted">Everything is here when you need it. Start with the basics, explore advanced controls anytime.</p></div>
              </div>
              <nav className="settings-tabs" aria-label="Settings sections">
                <a href="#settings-model">Basics</a>
                <a href="#settings-projects">Projects</a>
                {workspaceId && <a href="#settings-tools">Tools & activity</a>}
              </nav>
              {modelError && <p className="form-error model-error" role="status">{modelError}</p>}
              <section className="settings-section" id="settings-model">
                <details className="settings-model-details">
                  <summary><span><strong>Model preferences</strong><small>Optional. Axiom automatically chooses an eligible free model by default.</small></span><span className="settings-advanced-toggle">Customize</span></summary>
                  <label className="settings-model-select">Preferred model
                    <select aria-label="Preferred AI model" value={modelId ?? ""} disabled={modelSaving} onChange={(event) => void updateModelPreference(event.target.value)}>
                      <option value="">Automatic / not selected</option>
                      {FREE_AGENT_MODELS.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                    </select>
                    <span className="muted">{FREE_AGENT_MODELS.find((model) => model.id === modelId)?.description ?? "Axiom uses only eligible free routes when automatic routing is enabled."}</span>
                  </label>
                </details>
              </section>
              <section className="settings-section" id="settings-projects">
                <div className="settings-section-heading">
                  <div><h2>Projects</h2><p className="muted">Connect repositories and choose which project opens in your workspace.</p></div>
                  <button className="primary-button compact" type="button" onClick={() => setShowCreator((value) => !value)}>Add project</button>
                </div>
                {tenants.length > 1 && <label className="settings-inline-select">Organization
                  <select value={tenantId} onChange={(event) => setTenantId(event.target.value)}>
                    {tenants.map((tenant) => <option key={tenant.tenantId} value={tenant.tenantId}>{tenant.name} · {tenant.role}</option>)}
                  </select>
                </label>}
                <div className="settings-project-list">
                  {loadingWorkspaces ? <p className="muted">Loading projects…</p> : workspaces.length === 0 ? <p className="muted">No projects connected yet. Add a GitHub repository to get started.</p> : workspaces.map((workspace) => (
                    <div className="settings-project-row" key={workspace.workspaceId}>
                      <div><strong>{workspace.repositoryUrl.replace("https://github.com/", "")}</strong><span>{workspace.role} · active</span></div>
                      <div className="button-row">
                        {workspaceId === workspace.workspaceId ? <span className="settings-active-label">Current project</span> : <button className="quiet-button" type="button" onClick={() => selectWorkspace(workspace.workspaceId)}>Use project</button>}
                        {(selectedTenant?.role === "owner" || selectedTenant?.role === "admin") && <button className="danger-button" type="button" onClick={() => void deleteWorkspace(workspace)}>Archive</button>}
                      </div>
                    </div>
                  ))}
                </div>
                {showCreator && <WorkspaceCreator tenantId={tenantId} onCreated={(workspace) => { setWorkspaces((items) => [...items, workspace]); selectWorkspace(workspace.workspaceId); setShowCreator(false); setActiveView("home"); }} onCancel={() => setShowCreator(false)} />}
                <div className="settings-secondary-actions">
                  <button className="quiet-button" type="button" onClick={() => setShowOrganizationCreator((value) => !value)}>New organization</button>
                </div>
                {showOrganizationCreator && <OrganizationCreator onCreated={(nextTenants, createdTenantId) => { setTenants(nextTenants); setTenantId(createdTenantId); setWorkspaceId(""); setWorkspaces([]); setShowOrganizationCreator(false); setShowCreator(false); }} onCancel={() => setShowOrganizationCreator(false)} />}
              </section>
              {workspaceId && (
                <section className="settings-section settings-advanced" id="settings-tools">
                  <details>
                    <summary className="settings-advanced-summary">
                      <span><strong>Advanced tools & activity</strong><small>Connected agents, permissions, execution history, and project operations.</small></span>
                      <span className="settings-advanced-toggle">Show details</span>
                    </summary>
                    <div className="settings-advanced-content">
                      {(() => {
                        const activeWorkspace = workspaces.find((item) => item.workspaceId === workspaceId);
                        return activeWorkspace && (activeWorkspace.role === "owner" || activeWorkspace.role === "admin")
                          ? <>
                            <LocalWorkerManager tenantId={tenantId} workspaceId={workspaceId} />
                            <AxiomRuntimeManager tenantId={tenantId} workspaceId={workspaceId} />
                            <ExternalAgentAccessManager tenantId={tenantId} workspaceId={workspaceId} />
                          </>
                          : null;
                      })()}
                      <OrchestrationMonitor key={`${tenantId}:${workspaceId}:settings`} tenantId={tenantId} workspaceId={workspaceId} />
                    </div>
                  </details>
                </section>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}



type LocalWorkerView = {
  workerId: string;
  label: string;
  keyId: string;
  publicKeyFingerprint: string;
  capabilities: string[];
  status: "active" | "paused" | "revoked";
  pairedAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
};

function LocalWorkerManager({ tenantId, workspaceId }: { tenantId: string; workspaceId: string }) {
  const [workers, setWorkers] = useState<LocalWorkerView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pairLabel, setPairLabel] = useState("");
  const [publicKeyPem, setPublicKeyPem] = useState("");
  const [pairingChallenge, setPairingChallenge] = useState<{
    challengeId: string; tenantId: string; workspaceId: string; actorSubject: string;
    keyId: string; challenge: string; expiresAt: number;
  } | null>(null);
  const [pairingSignature, setPairingSignature] = useState("");
  const [pairingPending, setPairingPending] = useState(false);
  const endpoint = `/api/workspaces/${encodeURIComponent(workspaceId)}/workers`;

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<{ workers?: LocalWorkerView[] }>(endpoint, {}, tenantId);
      if (!Array.isArray(result.workers)) throw new Error("The local-worker response was invalid.");
      setWorkers(result.workers);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Paired workers could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [endpoint, tenantId]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function createPairingChallenge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPairingPending(true);
    setError("");
    setMessage("");
    try {
      const result = await apiRequest<{ challenge?: NonNullable<typeof pairingChallenge> }>(`${endpoint}/pairing-challenges`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: pairLabel.trim(), publicKeyPem: publicKeyPem.trim() }),
      }, tenantId);
      if (!result.challenge || result.challenge.workspaceId !== workspaceId || !Number.isSafeInteger(result.challenge.expiresAt)) {
        throw new Error("The pairing challenge response was invalid.");
      }
      setPairingChallenge(result.challenge);
      setPairingSignature("");
      setMessage("Challenge created. Sign it locally with the private key, then submit the signature below.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The pairing challenge could not be created.");
    } finally {
      setPairingPending(false);
    }
  }

  async function completePairing() {
    if (!pairingChallenge || !/^[A-Za-z0-9_-]{86}$/.test(pairingSignature.trim())) {
      setError("Enter the 86-character Ed25519 pairing signature.");
      return;
    }
    if (pairingChallenge.expiresAt <= Date.now()) {
      setError("This pairing challenge has expired. Create a new one.");
      setPairingChallenge(null);
      return;
    }
    setPairingPending(true);
    setError("");
    setMessage("");
    try {
      await apiRequest<{ worker: LocalWorkerView }>(`${endpoint}/pairing-challenges/${encodeURIComponent(pairingChallenge.challengeId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ signature: pairingSignature.trim() }),
      }, tenantId);
      setPairingChallenge(null);
      setPairingSignature("");
      setPairLabel("");
      setPublicKeyPem("");
      setMessage("Worker paired. It has only the node_builtin_tests capability and is not started automatically.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The worker could not be paired.");
    } finally {
      setPairingPending(false);
    }
  }

  async function updateWorker(worker: LocalWorkerView, action: "pause" | "resume" | "revoke") {
    if (action === "revoke" && !window.confirm(`Permanently revoke worker “${worker.label}”? This cannot be undone.`)) return;
    setBusyId(worker.workerId);
    setError("");
    setMessage("");
    try {
      if (action === "revoke") {
        await apiRequest(`${endpoint}/${encodeURIComponent(worker.workerId)}`, { method: "DELETE" }, tenantId);
      } else {
        await apiRequest(`${endpoint}/${encodeURIComponent(worker.workerId)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: action === "pause" ? "paused" : "active" }),
        }, tenantId);
      }
      setMessage(action === "revoke" ? "Worker revoked. It can no longer authenticate." : action === "pause" ? "Worker paused. New jobs and lease renewals are blocked." : "Worker resumed.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The worker could not be updated.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="local-worker-manager" aria-labelledby="local-worker-manager-title">
      <div className="section-title">
        <div><p className="eyebrow">ZERO-COST LOCAL EXECUTION</p><h3 id="local-worker-manager-title">Paired local workers</h3></div>
        <button className="quiet-button" type="button" onClick={() => void refresh()} disabled={loading}>Refresh</button>
      </div>
      <p className="muted">Workers run on machines you control. Pairing uses a short-lived proof-of-possession challenge. Private keys stay on the operator machine; this browser receives only the public key and one-time signature.</p>
      <details className="local-worker-pairing">
        <summary>Pair a machine you control</summary>
        <ol className="local-worker-pairing-steps">
          <li>On the Linux/WSL2 machine, run <code>node scripts/local-worker-operator.mjs keygen --path /absolute/path/axiom-worker.key</code>.</li>
          <li>Paste the generated <strong>publicKeyPem</strong> below. Never paste or upload the private key.</li>
          <li>Save the challenge JSON, then run <code>node scripts/local-worker-operator.mjs sign-pairing --key /absolute/path/axiom-worker.key --challenge-file ./worker-pairing-challenge.json</code>.</li>
          <li>Paste the returned signature to complete pairing. The worker is not started automatically.</li>
        </ol>
        <form className="local-worker-pairing-form" onSubmit={(event) => void createPairingChallenge(event)}>
          <label>Machine label
            <input value={pairLabel} onChange={(event) => setPairLabel(event.target.value)} required maxLength={80} autoComplete="off" placeholder="e.g. ROG G16 · WSL2" />
          </label>
          <label>Ed25519 public key
            <textarea value={publicKeyPem} onChange={(event) => setPublicKeyPem(event.target.value)} required maxLength={512} rows={4} spellCheck={false} placeholder="-----BEGIN PUBLIC KEY-----" />
          </label>
          <button className="primary-button compact" type="submit" disabled={pairingPending || !pairLabel.trim() || !publicKeyPem.trim()}>
            {pairingPending ? "Creating challenge…" : "Create pairing challenge"}
          </button>
        </form>
        {pairingChallenge && (
          <div className="local-worker-challenge">
            <div><strong>One-time challenge</strong><small>Expires {new Date(pairingChallenge.expiresAt).toLocaleTimeString()}</small></div>
            <textarea aria-label="Pairing challenge JSON" readOnly rows={7} value={JSON.stringify(pairingChallenge, null, 2)} onFocus={(event) => event.currentTarget.select()} />
            <button className="quiet-button" type="button" onClick={() => void navigator.clipboard.writeText(JSON.stringify(pairingChallenge, null, 2)).then(() => setMessage("Challenge JSON copied."), () => setError("Clipboard access failed. Select and copy the challenge JSON manually."))}>Copy challenge JSON</button>
            <label>Signature from the local operator command
              <input value={pairingSignature} onChange={(event) => setPairingSignature(event.target.value)} maxLength={86} autoComplete="off" spellCheck={false} placeholder="86-character Ed25519 signature" />
            </label>
            <button className="primary-button compact" type="button" onClick={() => void completePairing()} disabled={pairingPending || pairingSignature.trim().length !== 86}>
              {pairingPending ? "Verifying proof…" : "Complete pairing"}
            </button>
          </div>
        )}
      </details>
      {error && <p className="form-error" role="alert">{error}</p>}
      {message && <p className="form-success" role="status">{message}</p>}
      <div className="local-worker-list" aria-live="polite">
        {loading ? <p className="muted activity-empty">Loading paired workers…</p> : workers.length === 0 ? (
          <p className="muted activity-empty">No local workers are paired to this workspace.</p>
        ) : workers.map((worker) => (
          <article className="local-worker-row" key={worker.workerId}>
            <div className="local-worker-copy">
              <strong>{worker.label}</strong>
              <span className={`local-worker-status local-worker-status-${worker.status}`}>{worker.status}</span>
              <small>Key fingerprint · SHA-256 · {worker.publicKeyFingerprint.match(/.{1,4}/g)?.join(":") ?? worker.publicKeyFingerprint}</small>
              <small>Capabilities · {worker.capabilities.join(" · ") || "none"}</small>
              <small>Paired {activityTime(worker.pairedAt)} · Last seen {worker.lastSeenAt ? activityTime(worker.lastSeenAt) : "Never"}</small>
            </div>
            {worker.status !== "revoked" && (
              <div className="local-worker-actions">
                <button className="quiet-button" type="button" disabled={busyId === worker.workerId} onClick={() => void updateWorker(worker, worker.status === "active" ? "pause" : "resume")}>
                  {busyId === worker.workerId ? "Updating…" : worker.status === "active" ? "Pause" : "Resume"}
                </button>
                <button className="danger-button" type="button" disabled={busyId === worker.workerId} onClick={() => void updateWorker(worker, "revoke")}>Revoke</button>
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

type ExternalAgentCapability = "project.read" | "task.read" | "artifact.read" | "patch.submit" | "project.control" | "nova.chat";
type ExternalAgentGrantView = {
  grantId: string;
  oauthClientId: string;
  capabilities: ExternalAgentCapability[];
  expiresAt: number;
  revokedAt: number | null;
};
const EXTERNAL_AGENT_CAPABILITY_OPTIONS: { value: ExternalAgentCapability; label: string; description: string }[] = [
  { value: "project.read", label: "Project status", description: "Read project plans, status, and task activity." },
  { value: "task.read", label: "Task details", description: "Read task-level information exposed by approved tools." },
  { value: "artifact.read", label: "Deliverables", description: "List and download project artifacts." },
  { value: "patch.submit", label: "Submit patches", description: "Submit bounded code changes for Axiom review." },
  { value: "project.control", label: "Project controls", description: "Request project control actions such as cancellation." },
  { value: "nova.chat", label: "Nova conversation handoff", description: "Let this approved ChatGPT client claim assigned chat turns and submit replies into your durable transcript. Free-only, expires automatically, and can be revoked." },
];

function ExternalAgentAccessManager({ tenantId, workspaceId }: { tenantId: string; workspaceId: string }) {
  const [grants, setGrants] = useState<ExternalAgentGrantView[]>([]);
  const [clientId, setClientId] = useState("");
  const [capabilities, setCapabilities] = useState<ExternalAgentCapability[]>(["project.read"]);
  const [expiryDays, setExpiryDays] = useState("7");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const endpoint = `/api/workspaces/${encodeURIComponent(workspaceId)}/external-agent-grants`;

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<{ grants?: ExternalAgentGrantView[] }>(endpoint, {}, tenantId);
      if (!Array.isArray(result.grants)) throw new Error("The connected-agent access response was invalid.");
      setGrants(result.grants);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Connected-agent access could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [endpoint, tenantId]);

  useEffect(() => { void refresh(); }, [refresh]);

  function toggleCapability(value: ExternalAgentCapability) {
    setCapabilities((current) => current.includes(value)
      ? current.filter((item) => item !== value)
      : [...current, value]);
  }

  async function createGrant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    setMessage("");
    try {
      await apiRequest<{ grant: ExternalAgentGrantView }>(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          oauthClientId: clientId.trim(),
          capabilities,
          expiresInMs: Number(expiryDays) * 24 * 60 * 60 * 1000,
        }),
      }, tenantId);
      setClientId("");
      setCapabilities(["project.read"]);
      setExpiryDays("7");
      setMessage("Access granted. The connected application is limited to the permissions selected above.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The access grant could not be created.");
    } finally {
      setPending(false);
    }
  }

  async function revokeGrant(grantId: string) {
    setRevokingId(grantId);
    setError("");
    setMessage("");
    try {
      await apiRequest<{ revoked: boolean }>(`${endpoint}/${encodeURIComponent(grantId)}`, { method: "DELETE" }, tenantId);
      setMessage("Access revoked. Future requests using this grant will be denied.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The access grant could not be revoked.");
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <section className="external-agent-access" aria-labelledby="external-agent-access-title">
      <div className="section-title">
        <div>
          <p className="eyebrow">CONNECTED APPLICATIONS</p>
          <h3 id="external-agent-access-title">External-agent access</h3>
        </div>
        <button className="quiet-button" type="button" onClick={() => void refresh()} disabled={loading}>Refresh</button>
      </div>
      <p className="muted">Approve only OAuth client IDs configured as trusted by this Axiom deployment. Each grant is scoped to this workspace, your account, selected capabilities, and an expiry. You can revoke it at any time.</p>
      <form className="external-agent-grant-form" onSubmit={(event) => void createGrant(event)}>
        <label>
          Approved OAuth client ID
          <input value={clientId} onChange={(event) => setClientId(event.target.value)} required maxLength={255} autoComplete="off" spellCheck={false} placeholder="Client ID from your OAuth provider" />
        </label>
        <fieldset className="external-agent-capabilities">
          <legend>Permissions</legend>
          {EXTERNAL_AGENT_CAPABILITY_OPTIONS.map((option) => (
            <label className="external-agent-capability" key={option.value}>
              <input type="checkbox" checked={capabilities.includes(option.value)} onChange={() => toggleCapability(option.value)} />
              <span><strong>{option.label}</strong><small>{option.description}</small></span>
            </label>
          ))}
        </fieldset>
        <label>
          Grant duration
          <select value={expiryDays} onChange={(event) => setExpiryDays(event.target.value)}>
            <option value="1">1 day</option>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
          </select>
        </label>
        <button className="primary-button compact" type="submit" disabled={pending || !clientId.trim() || capabilities.length === 0}>
          {pending ? "Granting access…" : "Grant access"}
        </button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {message && <p className="form-success" role="status">{message}</p>}
      <div className="external-agent-grant-list">
        <h4>Existing grants</h4>
        {loading ? <p className="muted activity-empty">Loading access grants…</p> : grants.length === 0 ? (
          <p className="muted activity-empty">No external-agent grants have been created by your account in this workspace.</p>
        ) : grants.map((grant) => {
          const expired = grant.expiresAt <= Date.now();
          const status = grant.revokedAt !== null ? "Revoked" : expired ? "Expired" : "Active";
          return (
            <article className="external-agent-grant" key={grant.grantId}>
              <div className="external-agent-grant-copy">
                <strong>{grant.oauthClientId}</strong>
                <small>{status} · expires {new Date(grant.expiresAt).toLocaleString()}</small>
                <small>{grant.capabilities.join(" · ")}</small>
              </div>
              {status === "Active" && (
                <button className="danger-button" type="button" disabled={revokingId === grant.grantId} onClick={() => void revokeGrant(grant.grantId)}>
                  {revokingId === grant.grantId ? "Revoking…" : "Revoke"}
                </button>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

type WorkspaceOrchestrationTask = {
  id: string;
  role: string;
  status: "queued" | "ready" | "running" | "waiting-for-approval" | "succeeded" | "failed" | "blocked" | "cancelled" | "timed-out";
  attemptCount: number;
  maxAttempts: number;
};

type WorkspaceOrchestration = {
  id: string;
  projectName: string | null;
  status: "queued" | "ready" | "running" | "waiting_for_approval" | "succeeded" | "failed" | "cancelled";
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  taskCount: number;
  tasks: WorkspaceOrchestrationTask[];
  tasksTruncated: boolean;
};

type ProjectArtifact = {
  artifactId: string;
  artifactName: string;
  version: number;
  filename: string;
  mediaType: string;
  byteSize: number;
  sha256: string;
  acceptanceStatus: "pending" | "passed" | "failed" | "accepted_with_exception";
  createdAt: string;
};

type DurableProjectRun = {
  id: string;
  tenantId: string;
  workspaceId: string;
  projectName: string;
  objective: string;
  brief: Record<string, unknown>;
  planSnapshot: Record<string, unknown>;
  acceptanceCriteria: string[];
  requestKey: string;
  sourceRevision: string | null;
  planVersion: string;
  status: string;
  maxConcurrency: number;
  taskCounts: Record<string, number>;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  activityEvents: Array<{ id: string; eventType: "orchestration.created" | "orchestration.status_changed"; actorKind: "system"; fromStatus: string | null; toStatus: string; summary: string; occurredAt: string }>;
};

type WorkspaceActivityEvent = {
  id: string;
  taskId: string;
  eventType: "task.created" | "task.status_changed";
  actor: { kind: "system" | "worker" };
  fromStatus?: string;
  toStatus: string;
  summary: string;
  occurredAt: string;
};

type WorkspaceActivityPage = {
  events: WorkspaceActivityEvent[];
  page: { limit: number; hasMore: boolean; nextCursor: string | null };
};

function activityTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(date);
}

function ActivityTimeline({
  tenantId,
  workspaceId,
  orchestration,
}: {
  tenantId: string;
  workspaceId: string;
  orchestration: WorkspaceOrchestration;
}) {
  const [expanded, setExpanded] = useState(false);
  const [events, setEvents] = useState<WorkspaceActivityEvent[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const initialized = useRef(false);
  const busy = useRef(false);
  const latestCursor = useRef<string | null>(null);
  const pageCursor = useRef<string | null>(null);
  const taskRoles = useMemo(
    () => new Map(orchestration.tasks.map((task) => [task.id, task.role])),
    [orchestration.tasks],
  );

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    async function refresh() {
      if (busy.current) {
        if (active) timer = setTimeout(refresh, 2_000);
        return;
      }
      busy.current = true;
      controller = new AbortController();
      if (!initialized.current) setLoading(true);
      try {
        const after = latestCursor.current;
        const query = after ? `?after=${encodeURIComponent(after)}` : "";
        const result = await apiRequest<WorkspaceActivityPage>(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/orchestrations/${encodeURIComponent(orchestration.id)}/activity${query}`,
          { signal: controller.signal },
          tenantId,
        );
        if (!active) return;
        if (!initialized.current) {
          setEvents(result.events);
          pageCursor.current = result.page.nextCursor;
          setHasMore(result.page.hasMore);
          initialized.current = true;
        } else if (result.events.length > 0) {
          setEvents((current) => {
            const known = new Set(current.map((event) => event.id));
            return [...current, ...result.events.filter((event) => !known.has(event.id))];
          });
        }
        if (result.events.length > 0) {
          latestCursor.current = result.events[result.events.length - 1]!.id;
        }
        setError("");
      } catch (reason) {
        if (active && !controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "Activity history is unavailable.");
        }
      } finally {
        busy.current = false;
        if (active) {
          setLoading(false);
          timer = setTimeout(refresh, 12_000);
        }
      }
    }

    void refresh();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      controller?.abort();
    };
  }, [expanded, orchestration.id, tenantId, workspaceId]);

  async function loadMore() {
    if (!pageCursor.current || loadingMore || busy.current) return;
    busy.current = true;
    setLoadingMore(true);
    try {
      const result = await apiRequest<WorkspaceActivityPage>(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/orchestrations/${encodeURIComponent(orchestration.id)}/activity?after=${encodeURIComponent(pageCursor.current)}`,
        {},
        tenantId,
      );
      setEvents((current) => {
        const known = new Set(current.map((event) => event.id));
        return [...current, ...result.events.filter((event) => !known.has(event.id))];
      });
      pageCursor.current = result.page.nextCursor;
      setHasMore(result.page.hasMore);
      if (result.events.length > 0) latestCursor.current = result.events[result.events.length - 1]!.id;
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "More activity could not be loaded.");
    } finally {
      busy.current = false;
      setLoadingMore(false);
    }
  }

  return (
    <div className="orchestration-activity">
      <button
        className="activity-toggle"
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span>Activity history</span>
        <span className="activity-toggle-meta">{expanded ? "Hide" : "Show"}</span>
      </button>
      {expanded && (
        <div className="activity-panel" aria-live="polite">
          {error && <p className="orchestration-error" role="status">{error}</p>}
          {loading && <p className="muted activity-empty">Loading recorded activity…</p>}
          {!loading && events.length === 0 && !error && (
            <p className="muted activity-empty">No task activity has been recorded yet.</p>
          )}
          {events.length > 0 && (
            <ol className="activity-list">
              {events.map((event) => {
                const role = taskRoles.get(event.taskId) ?? "task";
                const transition = event.fromStatus
                  ? `${event.fromStatus.replaceAll("-", " ")} → ${event.toStatus.replaceAll("-", " ")}`
                  : event.toStatus.replaceAll("-", " ");
                return (
                  <li className="activity-event" key={event.id}>
                    <span className="activity-event-marker" aria-hidden="true" />
                    <div className="activity-event-content">
                      <div className="activity-event-heading">
                        <span className="activity-event-role">{role.replaceAll("-", " ")}</span>
                        <time dateTime={event.occurredAt}>{activityTime(event.occurredAt)}</time>
                      </div>
                      <p>{event.summary}</p>
                      <span className="activity-event-meta">
                        {event.eventType === "task.created" ? "Task created" : transition}
                        <span aria-hidden="true"> · </span>{event.actor.kind}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {hasMore && (
            <button className="quiet-button activity-more" type="button" disabled={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? "Loading…" : "Load more activity"}
            </button>
          )}
          <p className="activity-refresh-note">Recorded events refresh every 12 seconds while open.</p>
        </div>
      )}
    </div>
  );
}

function ProjectRunDetails({ tenantId, workspaceId, orchestrationId }: {
  tenantId: string;
  workspaceId: string;
  orchestrationId: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [projectRun, setProjectRun] = useState<DurableProjectRun | null>(null);
  const [artifacts, setArtifacts] = useState<ProjectArtifact[]>([]);
  const [loading, setLoading] = useState(false);
  const [artifactsLoading, setArtifactsLoading] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [artifactError, setArtifactError] = useState("");

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    apiRequest<{ projectRun: DurableProjectRun }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/orchestrations/${encodeURIComponent(orchestrationId)}`,
      { signal: controller.signal },
      tenantId,
    ).then((result) => {
      if (!active) return;
      setProjectRun(result.projectRun);
      setError("");
    }).catch((reason) => {
      if (active && !controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : "Project brief is unavailable.");
      }
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [expanded, orchestrationId, tenantId, workspaceId]);

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    const controller = new AbortController();
    setArtifactsLoading(true);
    apiRequest<{ artifacts: ProjectArtifact[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/orchestrations/${encodeURIComponent(orchestrationId)}/artifacts`,
      { signal: controller.signal },
      tenantId,
    ).then((result) => {
      if (!active) return;
      setArtifacts(result.artifacts);
      setArtifactError("");
    }).catch((reason) => {
      if (active && !controller.signal.aborted) {
        setArtifactError(reason instanceof Error ? reason.message : "Project artifacts are unavailable.");
      }
    }).finally(() => {
      if (active) setArtifactsLoading(false);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [expanded, orchestrationId, tenantId, workspaceId]);

  async function downloadArtifact(artifact: ProjectArtifact) {
    setDownloadingId(artifact.artifactId);
    setArtifactError("");
    try {
      const token = await accessToken();
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/orchestrations/${encodeURIComponent(orchestrationId)}/artifacts?artifactId=${encodeURIComponent(artifact.artifactId)}`,
        {
          headers: {
            authorization: `Bearer ${token}`,
            "x-engineering-director-tenant": tenantId,
          },
          cache: "no-store",
        },
      );
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(payload.error ?? "Artifact download failed.");
      }
      const blob = await response.blob();
      if (blob.size !== artifact.byteSize) throw new Error("Downloaded artifact size did not match its manifest.");
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = artifact.filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    } catch (reason) {
      setArtifactError(reason instanceof Error ? reason.message : "Artifact download failed.");
    } finally {
      setDownloadingId(null);
    }
  }

  return (
    <div className="orchestration-activity">
      <button
        className="activity-toggle"
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span>Project brief, plan and deliverables</span>
        <span className="activity-toggle-meta">{expanded ? "Hide" : "View"}</span>
      </button>
      {expanded && (
        <div className="activity-panel">
          {loading && <p className="muted activity-empty">Loading saved project brief…</p>}
          {error && <p className="orchestration-error" role="status">{error}</p>}
          {projectRun && (
            <div className="project-run-details">
              <h4>{projectRun.projectName}</h4>
              <p>{projectRun.objective}</p>
              <p className="activity-event-meta">
                Plan {projectRun.planVersion} · concurrency {projectRun.maxConcurrency}
                {projectRun.sourceRevision ? ` · source ${projectRun.sourceRevision.slice(0, 12)}` : ""}
              </p>
              <h5>Project lifecycle</h5>
              {projectRun.activityEvents.length === 0 ? <p>No lifecycle events have been recorded.</p> : (
                <ol className="project-run-events">
                  {projectRun.activityEvents.map((event) => (
                    <li key={event.id}><span>{event.summary}</span><time dateTime={event.occurredAt}>{activityTime(event.occurredAt)}</time></li>
                  ))}
                </ol>
              )}
              <h5>Acceptance criteria</h5>
              <ul>
                {projectRun.acceptanceCriteria.map((criterion, index) => (
                  <li key={`${index}:${criterion}`}>{criterion}</li>
                ))}
              </ul>
              <h5>Saved execution plan</h5>
              <pre className="project-run-plan">{JSON.stringify(projectRun.planSnapshot, null, 2)}</pre>
            </div>
          )}
          <section className="project-artifacts" aria-label="Project deliverables">
            <h5>Deliverables</h5>
            {artifactsLoading && <p className="muted activity-empty">Loading verified artifacts…</p>}
            {artifactError && <p className="orchestration-error" role="status">{artifactError}</p>}
            {!artifactsLoading && artifacts.length === 0 && !artifactError && (
              <p className="muted activity-empty">No finalized deliverables have been published for this run.</p>
            )}
            {artifacts.length > 0 && (
              <ul className="project-artifact-list">
                {artifacts.map((artifact) => (
                  <li key={artifact.artifactId} className="project-artifact-item">
                    <div>
                      <strong>{artifact.filename}</strong>
                      <p className="activity-event-meta">
                        {artifact.artifactName} · v{artifact.version} · {artifact.mediaType} · {Math.ceil(artifact.byteSize / 1024)} KB
                      </p>
                      <p className="activity-event-meta">
                        SHA-256: <code>{artifact.sha256}</code>
                      </p>
                      <p className="activity-event-meta">
                        Acceptance: {artifact.acceptanceStatus.replaceAll("_", " ")}
                      </p>
                    </div>
                    <button
                      className="quiet-button"
                      type="button"
                      disabled={downloadingId !== null}
                      onClick={() => void downloadArtifact(artifact)}
                    >
                      {downloadingId === artifact.artifactId ? "Downloading…" : "Download"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function ProjectRunControls({ tenantId, workspaceId, orchestrationId, projectName, status }: {
  tenantId: string;
  workspaceId: string;
  orchestrationId: string;
  projectName: string;
  status: WorkspaceOrchestration["status"];
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [cancelled, setCancelled] = useState(false);
  if (cancelled) return <p className="activity-event-meta" role="status">{message}</p>;
  if (!["queued", "ready", "running", "waiting_for_approval"].includes(status)) return null;

  async function cancel() {
    if (pending || !window.confirm(
      `Cancel "${projectName}"? Pending tasks will be cancelled and active worker leases revoked. Completed task records will remain.`,
    )) return;
    setPending(true);
    setError("");
    setMessage("");
    try {
      const result = await apiRequest<{ status: string; cancelledTaskCount: number }>(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/orchestrations/${encodeURIComponent(orchestrationId)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "cancel" }),
        },
        tenantId,
      );
      setMessage(`Cancelled. ${result.cancelledTaskCount} active task(s) stopped.`);
      setCancelled(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The project run could not be cancelled.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="project-run-controls">
      <button className="quiet-button" type="button" disabled={pending} onClick={() => void cancel()}>
        {pending ? "Cancelling…" : "Cancel project"}
      </button>
      {message && <p className="activity-event-meta" role="status">{message}</p>}
      {error && <p className="orchestration-error" role="alert">{error}</p>}
    </div>
  );
}

function OrchestrationMonitor({ tenantId, workspaceId }: { tenantId: string; workspaceId: string }) {
  const [orchestrations, setOrchestrations] = useState<WorkspaceOrchestration[]>([]);
  const [loadError, setLoadError] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    async function refresh() {
      controller = new AbortController();
      try {
        const result = await apiRequest<{ orchestrations: WorkspaceOrchestration[] }>(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/orchestrations`,
          { signal: controller.signal },
          tenantId,
        );
        if (!active) return;
        setOrchestrations(result.orchestrations);
        setLoadError("");
        setLoaded(true);
      } catch (reason) {
        if (!active || controller?.signal.aborted) return;
        setLoadError(reason instanceof Error ? reason.message : "Orchestration status is unavailable.");
        setLoaded(true);
      } finally {
        if (active) timer = setTimeout(refresh, 12_000);
      }
    }

    void refresh();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      controller?.abort();
    };
  }, [tenantId, workspaceId]);

  return (
    <section className="orchestration-monitor" id="activity" aria-label="Durable project work">
      <div className="orchestration-monitor-heading">
        <div>
          <p className="eyebrow">WORK QUEUE</p>
          <h3>Durable project work</h3>
        </div>
        <span className="orchestration-refresh">Refreshes every 12 seconds</span>
      </div>
      {loadError && <p className="orchestration-error" role="status">{loadError}</p>}
      {!loaded ? (
        <p className="muted orchestration-empty">Checking persisted work…</p>
      ) : orchestrations.length === 0 ? (
        <p className="muted orchestration-empty">
          {loadError ? "Durable work could not be confirmed." : "No durable plans have been queued for this workspace."}
        </p>
      ) : (
        <div className="orchestration-list">
          {orchestrations.map((orchestration) => (
            <article className="orchestration-card" key={orchestration.id}>
              <div className="orchestration-card-heading">
                <span className={`orchestration-state state-${orchestration.status}`}>
                  <span aria-hidden="true" />
                  {orchestration.status.replaceAll("_", " ")}
                </span>
                <span className="orchestration-count">{orchestration.taskCount} tasks</span>
              </div>
              <div className="orchestration-tasks">
                {orchestration.tasks.map((task) => (
                  <div className="orchestration-task" key={task.id}>
                    <span className={`task-state-dot task-${task.status}`} aria-hidden="true" />
                    <span className="orchestration-task-role">{task.role.replaceAll("-", " ")}</span>
                    <span className="orchestration-task-status">{task.status.replaceAll("-", " ")}</span>
                    <span className="orchestration-attempts">{task.attemptCount}/{task.maxAttempts}</span>
                  </div>
                ))}
                {orchestration.tasksTruncated && (
                  <p className="orchestration-truncated">Showing 20 of {orchestration.taskCount} tasks.</p>
                )}
              </div>
              {(orchestration.status === "queued" || orchestration.status === "ready") && (
                <p className="orchestration-note">
                  {orchestration.status === "ready"
                    ? "Dependency-ready and waiting for a worker. No agent execution has started."
                    : "Persisted and waiting for dependencies or a worker. No agent execution has started."}
                </p>
              )}
              {orchestration.projectName && (
                <ProjectRunDetails tenantId={tenantId} workspaceId={workspaceId} orchestrationId={orchestration.id} />
              )}
              {orchestration.projectName && (
                <ProjectRunControls
                  tenantId={tenantId}
                  workspaceId={workspaceId}
                  orchestrationId={orchestration.id}
                  projectName={orchestration.projectName}
                  status={orchestration.status}
                />
              )}
              <ActivityTimeline tenantId={tenantId} workspaceId={workspaceId} orchestration={orchestration} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function AgentChat({ tenantId, workspaceId }: { tenantId: string; workspaceId: string }) {
  const storageKey = `ed:chat:${tenantId}:${workspaceId}`;
  const [saved, setSaved] = useState<SavedChat | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      setSaved(raw ? JSON.parse(raw) as SavedChat : {});
    } catch {
      setSaved({});
    }
  }, [storageKey]);

  if (saved === null) return <div className="chat-loading">Opening your engineering session…</div>;
  return <AgentConversation
    key={storageKey}
    tenantId={tenantId}
    workspaceId={workspaceId}
    storageKey={storageKey}
    saved={saved}
  />;
}

function AgentConversation({
  tenantId,
  workspaceId,
  storageKey,
  saved,
}: {
  tenantId: string;
  workspaceId: string;
  storageKey: string;
  saved: SavedChat;
}) {
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState("");
  const [focusComposerAfterNewSession, setFocusComposerAfterNewSession] = useState(false);
  const [screenshots, setScreenshots] = useState<ScreenshotDraft[]>([]);
  const [visionPending, setVisionPending] = useState(false);
  const [durableConversationId, setDurableConversationId] = useState<string | null>(null);
  const [durableConversations, setDurableConversations] = useState<DurableChatConversation[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [durableMessages, setDurableMessages] = useState<DurableChatMessage[]>([]);
  const [durableChatError, setDurableChatError] = useState("");
  const [novaPending, setNovaPending] = useState(false);
  const [novaExpired, setNovaExpired] = useState(false);
  const [novaSending, setNovaSending] = useState(false);
  const [novaCancelling, setNovaCancelling] = useState(false);
  const pendingHandoffRef = useRef<{
    assignmentId: string;
    correlationId: string;
    expiresAt: string;
    conversationId: string;
    turnId: string;
    idempotencyKey: string;
    userMessage: string;
  } | null>(null);
  const chatHistoryRef = useRef<HTMLDivElement | null>(null);
  const followChatRef = useRef(true);
  const agent = useEveAgent({
    auth: {
      bearer: async () => await accessToken(),
    },
    headers: async () => ({
      "x-engineering-director-tenant": tenantId,
      "x-engineering-director-workspace": workspaceId,
    }),
    initialEvents: saved.events ?? [],
    initialSession: saved.session,
    resume: saved.session !== undefined,
    followAgents: true,
  });

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void (async () => {
      const token = await accessToken();
      const headers = {
        authorization: `Bearer ${token}`,
        "x-engineering-director-tenant": tenantId,
        "x-engineering-director-workspace": workspaceId,
      };
      const response = await fetch("/api/chat/conversations?limit=30", {
        headers, cache: "no-store", signal: controller.signal,
      });
      const payload = await response.json().catch(() => ({})) as {
        conversations?: DurableChatConversation[];
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error ?? "Durable chat history is unavailable.");
      const conversations = Array.isArray(payload.conversations)
        ? payload.conversations.filter((item) =>
            typeof item?.id === "string" && typeof item.title === "string" &&
            (item.status === "active" || item.status === "archived") &&
            typeof item.createdAt === "string" && typeof item.updatedAt === "string")
        : [];
      if (active) setDurableConversations(conversations);
      let selectedConversation = conversations.find((item) => item.status === "active") ?? null;
      if (!selectedConversation) {
        const created = await fetch("/api/chat/conversations", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          cache: "no-store",
          signal: controller.signal,
          body: JSON.stringify({}),
        });
        const createdPayload = await created.json().catch(() => ({})) as {
          conversation?: DurableChatConversation;
          error?: string;
        };
        if (!created.ok || typeof createdPayload.conversation?.id !== "string" ||
            typeof createdPayload.conversation.title !== "string" ||
            createdPayload.conversation.status !== "active" ||
            typeof createdPayload.conversation.createdAt !== "string" ||
            typeof createdPayload.conversation.updatedAt !== "string") {
          throw new Error(createdPayload.error ?? "A durable chat conversation could not be created.");
        }
        selectedConversation = createdPayload.conversation;
        if (active) setDurableConversations([selectedConversation]);
      }
      if (active) setDurableConversationId(selectedConversation.id);
    })().catch((reason) => {
      if (active && !controller.signal.aborted) {
        setDurableChatError(reason instanceof Error ? reason.message : "Durable chat history is unavailable.");
      }
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [tenantId, workspaceId]);

  useEffect(() => {
    if (!durableConversationId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    async function refreshDurableMessages() {
      try {
        const token = await accessToken();
        const response = await fetch(
          `/api/chat/messages?conversationId=${encodeURIComponent(durableConversationId!)}&limit=200`,
          {
            headers: {
              authorization: `Bearer ${token}`,
              "x-engineering-director-tenant": tenantId,
              "x-engineering-director-workspace": workspaceId,
            },
            cache: "no-store",
            signal: controller.signal,
          },
        );
        const payload = await response.json().catch(() => ({})) as {
          messages?: DurableChatMessage[];
          error?: string;
        };
        if (!response.ok || !Array.isArray(payload.messages)) {
          throw new Error(payload.error ?? "Durable chat messages could not be loaded.");
        }
        if (active) {
          setDurableMessages(payload.messages);
          setDurableChatError("");
          const lastMessage = payload.messages[payload.messages.length - 1];
          const waitingForNova = lastMessage?.role === "user";
          const expiresAt = typeof lastMessage?.provenance?.expiresAt === "string"
            ? Date.parse(lastMessage.provenance.expiresAt)
            : Number.NaN;
          const expired = waitingForNova && Number.isFinite(expiresAt) && expiresAt <= Date.now();
          setNovaExpired(expired);
          setNovaPending(waitingForNova && !expired);
        }
      } catch (reason) {
        if (active && !controller.signal.aborted) {
          setDurableChatError(reason instanceof Error ? reason.message : "Durable chat messages could not be loaded.");
        }
      } finally {
        if (active) timer = setTimeout(() => void refreshDurableMessages(), 4_000);
      }
    }
    void refreshDurableMessages();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      controller.abort();
    };
  }, [durableConversationId, tenantId, workspaceId]);

  const busy = agent.status === "busy" || agent.status === "resuming" || visionPending;
  const activeModelId = getLatestModelStartedId(agent.events);
  const activeModelLabel = activeModelId ? getAgentModelLabel(activeModelId) : undefined;
  const activeModelDisclosure = activeModelId ? getAgentModelDisclosure(activeModelId) : undefined;
  const prompts = openInteractions(agent.view).filter(
    (item) => item.request.kind !== "sign-in" && item.answer === undefined,
  );


  useEffect(() => {
    const history = chatHistoryRef.current;
    if (!history || !followChatRef.current) return;
    history.scrollTop = history.scrollHeight;
  }, [agent.messages, agent.events, agent.status, prompts]);

  function handleChatScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
    followChatRef.current = distanceFromBottom <= 96;
  }

  useEffect(() => {
    try {
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({ events: agent.events, session: agent.session }),
      );
    } catch {
      setSendError("This conversation is too large to save in this browser. It will remain available on the server.");
    }
  }, [agent.events, agent.session, storageKey]);

  async function selectScreenshots(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (files.length === 0) return;

    if (screenshots.length + files.length > 3) {
      setSendError("Attach no more than 3 screenshots at once.");
      return;
    }
    const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
    const totalBytes = screenshots.reduce((sum, item) => sum + item.byteLength, 0) +
      files.reduce((sum, file) => sum + file.size, 0);
    if (files.some((file) => !allowedTypes.has(file.type))) {
      setSendError("Use PNG, JPEG, or WebP screenshots.");
      return;
    }
    if (files.some((file) => file.size < 1 || file.size > 2_000_000)) {
      setSendError("Each screenshot must be 2 MB or smaller and cannot be empty.");
      return;
    }
    if (totalBytes > 2_800_000) {
      setSendError("The combined screenshot size must be 2.8 MB or less.");
      return;
    }

    try {
      const additions = await Promise.all(files.map(async (file): Promise<ScreenshotDraft> => {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === "string"
            ? resolve(reader.result)
            : reject(new Error("A screenshot could not be read."));
          reader.onerror = () => reject(new Error("A screenshot could not be read."));
          reader.readAsDataURL(file);
        });
        const separator = dataUrl.indexOf(",");
        if (separator < 0) throw new Error("A screenshot could not be encoded.");
        return {
          id: crypto.randomUUID(),
          name: file.name,
          mimeType: file.type as ScreenshotDraft["mimeType"],
          base64: dataUrl.slice(separator + 1),
          previewUrl: dataUrl,
          byteLength: file.size,
        };
      }));
      setScreenshots((current) => [...current, ...additions]);
      setSendError("");
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : "A screenshot could not be read.");
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if ((!message && screenshots.length === 0) || busy) return;
    setSendError("");
    try {
      let agentMessage = message;
      if (screenshots.length > 0) {
        setVisionPending(true);
        const token = await accessToken();
        const response = await fetch("/api/vision/analyze", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "x-engineering-director-tenant": tenantId,
            "x-engineering-director-workspace": workspaceId,
          },
          cache: "no-store",
          body: JSON.stringify({
            instruction: message,
            images: screenshots.map(({ mimeType, base64 }) => ({ mimeType, base64 })),
          }),
        });
        const payload = await response.json().catch(() => ({})) as { analysis?: string; error?: string };
        if (!response.ok || typeof payload.analysis !== "string" || !payload.analysis.trim()) {
          throw new Error(payload.error ?? "Screenshot analysis could not be completed.");
        }
        agentMessage = buildScreenshotEvidenceMessage(message, payload.analysis);
      }
      await agent.send(agentMessage);
      setDraft("");
      setScreenshots([]);
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : "The message could not be sent.");
    } finally {
      setVisionPending(false);
    }
  }


  async function sendToNova() {
    const message = draft.trim();
    if (!message || !durableConversationId || screenshots.length > 0 || novaSending || novaPending) return;
    setNovaSending(true);
    setDurableChatError("");
    try {
      const token = await accessToken();
      let pending = pendingHandoffRef.current;
      if (!pending || pending.userMessage !== message || pending.conversationId !== durableConversationId ||
          Date.parse(pending.expiresAt) <= Date.now()) {
        const turnId = crypto.randomUUID();
        pending = {
          assignmentId: crypto.randomUUID(),
          correlationId: crypto.randomUUID(),
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          conversationId: durableConversationId,
          turnId,
          idempotencyKey: `nova:${turnId}`,
          userMessage: message,
        };
        pendingHandoffRef.current = pending;
      }
      const response = await fetch("/api/chat/handoff", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-engineering-director-tenant": tenantId,
          "x-engineering-director-workspace": workspaceId,
        },
        cache: "no-store",
        body: JSON.stringify(pending),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string; status?: string };
      if (!response.ok) throw new Error(payload.error ?? "Nova handoff could not be queued.");
      setDraft("");
      setNovaExpired(false);
      setNovaPending(true);
    } catch (reason) {
      setDurableChatError(reason instanceof Error ? reason.message : "Nova handoff could not be queued.");
    } finally {
      setNovaSending(false);
    }
  }

  async function cancelNovaHandoff() {
    const lastMessage = durableMessages[durableMessages.length - 1];
    const assignmentId = typeof lastMessage?.provenance.assignmentId === "string"
      ? lastMessage.provenance.assignmentId
      : pendingHandoffRef.current?.conversationId === durableConversationId
        ? pendingHandoffRef.current.assignmentId
        : "";
    if (!assignmentId || !durableConversationId || !novaPending || novaCancelling) return;
    setNovaCancelling(true);
    setDurableChatError("");
    try {
      const token = await accessToken();
      const response = await fetch(`/api/chat/handoff?assignmentId=${encodeURIComponent(assignmentId)}`, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token}`,
          "x-engineering-director-tenant": tenantId,
          "x-engineering-director-workspace": workspaceId,
        },
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({})) as { error?: string; status?: string };
      if (response.status === 410) {
        setNovaPending(false);
        setNovaExpired(true);
        return;
      }
      if (!response.ok) throw new Error(payload.error ?? "Nova handoff could not be cancelled.");
      pendingHandoffRef.current = null;
      setNovaPending(false);
      setNovaExpired(false);
    } catch (reason) {
      setDurableChatError(reason instanceof Error ? reason.message : "Nova handoff could not be cancelled.");
    } finally {
      setNovaCancelling(false);
    }
  }

  const startNewSession = useCallback(async () => {
    try {
      await agent.newSession();
      const token = await accessToken();
      const created = await fetch("/api/chat/conversations", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-engineering-director-tenant": tenantId,
          "x-engineering-director-workspace": workspaceId,
        },
        cache: "no-store",
        body: JSON.stringify({}),
      });
      const payload = await created.json().catch(() => ({})) as {
        conversation?: DurableChatConversation;
        error?: string;
      };
      if (!created.ok || typeof payload.conversation?.id !== "string" ||
          typeof payload.conversation.title !== "string" ||
          payload.conversation.status !== "active" ||
          typeof payload.conversation.createdAt !== "string" ||
          typeof payload.conversation.updatedAt !== "string") {
        throw new Error(payload.error ?? "A new durable conversation could not be created.");
      }
      setDurableConversations((current) => [
        payload.conversation!,
        ...current.filter((item) => item.id !== payload.conversation!.id),
      ]);
      setDurableConversationId(payload.conversation.id);
      setDurableMessages([]);
      setNovaPending(false);
      setNovaExpired(false);
      pendingHandoffRef.current = null;
      window.localStorage.removeItem(storageKey);
      setDraft("");
      setScreenshots([]);
      setSendError("");
      setDurableChatError("");
    } catch (reason) {
      console.error("Axiom could not start a new durable conversation.", reason);
      setSendError("A new conversation could not be started.");
    } finally {
      setFocusComposerAfterNewSession(true);
    }
  }, [agent, storageKey, tenantId, workspaceId]);

  function selectDurableConversation(conversationId: string) {
    if (!conversationId || conversationId === durableConversationId || novaSending) return;
    pendingHandoffRef.current = null;
    setDurableMessages([]);
    setNovaPending(false);
    setNovaExpired(false);
    setDurableChatError("");
    setDurableConversationId(conversationId);
  }

  useEffect(() => {
    if (!focusComposerAfterNewSession) return;
    const frame = window.requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
      setFocusComposerAfterNewSession(false);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusComposerAfterNewSession, agent.session]);

  useEffect(() => {
    const handleNewSession = () => {
      // A new durable conversation is independent of the current Eve turn.
      // newSession() detaches this UI from the prior server session; it must
      // not be suppressed merely because the prior session is busy/resuming.
      void startNewSession();
    };
    window.addEventListener("apprentice:new-session", handleNewSession);
    const openHistory = () => {
      setHistoryOpen(true);
      window.requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".chat-history-search")?.focus());
    };
    window.addEventListener("apprentice:open-history", openHistory);
    return () => {
      window.removeEventListener("apprentice:new-session", handleNewSession);
      window.removeEventListener("apprentice:open-history", openHistory);
    };
  }, [busy, startNewSession]);

  return (
    <section className={busy ? "chat-panel agent-working" : "chat-panel"} id="chat">
      <div className="home-heading">
        <p className="eyebrow">THINK BROADLY. BUILD ANYTHING.</p>
        <h1>What would you like to work on?</h1>
        <p className="muted">Think broadly. Build anything. Finish what matters.</p>
      </div>
      {historyOpen && (
        <section className="chat-history-drawer" id="chat-history-drawer" aria-label="Your conversations">
          <div className="chat-history-drawer-heading">
            <div><p className="eyebrow">YOUR SPACE</p><h3>Recent chats</h3></div>
            <button className="primary-button compact" type="button" disabled={busy || novaSending || novaCancelling} onClick={() => { setHistoryOpen(false); void startNewSession(); }}>+ New chat</button>
          </div>
          <label className="chat-history-search-label">
            <span className="sr-only">Search conversations</span>
            <input className="chat-history-search" type="search" placeholder="Search your chats…" value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} />
          </label>
          <div className="chat-history-list" role="list">
            {durableConversations.filter((item) => item.status === "active" && item.title.toLowerCase().includes(historyQuery.trim().toLowerCase())).map((conversation) => (
              <button className={conversation.id === durableConversationId ? "chat-history-item selected" : "chat-history-item"} type="button" role="listitem" data-conversation-id={conversation.id} key={conversation.id} disabled={novaSending || novaCancelling} onClick={() => { selectDurableConversation(conversation.id); setHistoryOpen(false); }}>
                <span className="chat-history-item-icon" aria-hidden="true">✧</span>
                <span className="chat-history-item-copy"><strong>{conversation.title || "New conversation"}</strong><small>{new Date(conversation.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</small></span>
                {conversation.id === durableConversationId && <span className="chat-history-current">Open</span>}
              </button>
            ))}
            {durableConversations.filter((item) => item.status === "active" && item.title.toLowerCase().includes(historyQuery.trim().toLowerCase())).length === 0 && (
              <p className="chat-history-empty">{historyQuery ? "No chats match that search." : "Your conversations will appear here."}</p>
            )}
          </div>
        </section>
      )}
      <div className="chat-heading">
        <div><p className="eyebrow">YOUR ASSISTANT</p><h3>Conversation</h3></div>
        <div className="chat-controls">
          <span className={busy ? "status-pill working" : "status-pill"}>{visionPending ? "Analyzing screenshots" : agent.status === "busy" ? "Working" : agent.status === "resuming" ? "Reconnecting" : "Ready"}</span>
          <button className="quiet-button chat-history-toggle" type="button" aria-expanded={historyOpen} aria-controls="chat-history-drawer" onClick={() => setHistoryOpen((value) => !value)}>Chats <span aria-hidden="true">{historyOpen ? "▴" : "▾"}</span></button>
          {activeModelId && <span className="status-pill">Using {activeModelLabel ?? activeModelId}</span>}
          {activeModelDisclosure && <span className="chat-model-description">{activeModelDisclosure}</span>}
          <button className="quiet-button" type="button" disabled={busy} onClick={() => void startNewSession()}>New session</button>
        </div>
      </div>

      {(durableMessages.length > 0 || durableChatError) && (
        <section className="nova-handoff-transcript" aria-label="Durable Nova handoff transcript">
          <div className="orchestration-monitor-heading">
            <div><p className="eyebrow">CHATGPT HANDOFF</p><h3>Nova conversation</h3></div>
            <span className="orchestration-refresh">{novaPending ? "Waiting for approved Nova connection" : novaExpired ? "Last handoff expired" : "Saved to workspace"}</span>
          </div>
          {durableChatError && <p className="form-error" role="alert">{durableChatError}</p>}
          {durableMessages.map((message) => (
            <article className={message.role === "user" ? "chat-message user-message" : "chat-message assistant-message"} key={message.id}>
              <div className="message-role">{message.role === "user" ? "YOU" : message.role === "assistant" ? "NOVA" : "SYSTEM"}</div>
              <p className="message-text">{message.content}</p>
              {message.role === "assistant" && typeof message.provenance.provider === "string" && (
                <p className="muted model-quota">Source: {message.provenance.provider} · {String(message.provenance.model ?? "model not reported")} · {String(message.provenance.transport ?? "transport not reported")}</p>
              )}
            </article>
          ))}
          {novaPending && (
            <div className="nova-pending-actions">
              <p className="muted" role="status">Your message is saved. It is waiting for an explicitly approved ChatGPT MCP connection to claim and answer it. No paid fallback will run.</p>
              <button className="quiet-button" type="button" disabled={novaCancelling} onClick={() => void cancelNovaHandoff()}>
                {novaCancelling ? "Cancelling…" : "Cancel Nova request"}
              </button>
            </div>
          )}
          {novaExpired && <p className="muted" role="status">That handoff expired before it was claimed. Send the message again to create a fresh assignment.</p>}
        </section>
      )}
      <div ref={chatHistoryRef} className="chat-history" aria-live="polite" onScroll={handleChatScroll}>
        {agent.messages.length === 0 ? (
          <div className="chat-welcome">
            <span className="welcome-orb"><img src="/apprentice-mark.svg" alt="" /></span>
            <p className="eyebrow">AXIOM</p>
            <h3>Start anywhere.</h3>
            <p>Ask a question, explore an idea, or describe the outcome you want. We can work it out together.</p>
            <div className="starter-prompts">
              <button type="button" onClick={() => setDraft("Inspect this repository and explain its architecture, current state, and biggest risks.")}>Understand this codebase</button>
              <button type="button" onClick={() => setDraft("Review this project for bugs, security risks, and missing tests. Do not change files yet.")}>Review for problems</button>
              <button type="button" onClick={() => setDraft("Help me plan the next feature. First inspect the codebase and ask me only for essential decisions.")}>Plan a new feature</button>
            </div>
          </div>
        ) : agent.messages.map((message) => (
          <article className={message.role === "user" ? "chat-message user-message" : "chat-message assistant-message"} key={message.id}>
            <div className="message-role">{message.role === "user" ? "YOU" : "AXIOM"}</div>
            {message.parts.map((part, index) => part.type === "text"
              ? <p className="message-text" key={"id" in part ? part.id ?? index : index}>{part.text}</p>
              : <div className="message-event" key={"id" in part ? part.id ?? index : index}>{part.type === "tool" ? "Tool activity" : "Interaction"}</div>)}
          </article>
        ))}
        {prompts.map(({ interactionId, request }) => (
          <div className="approval-card" key={interactionId}>
            <p className="eyebrow">{request.kind === "approval" ? "YOUR APPROVAL IS REQUIRED" : "INPUT NEEDED"}</p>
            <p>{request.prompt}</p>
            <div className="button-row">
              {request.options?.map((option) => (
                <button className={option.id.toLowerCase().includes("approve") || option.id.toLowerCase().includes("allow") ? "primary-button compact" : "quiet-button"} key={option.id} type="button" disabled={agent.status === "resuming"} onClick={() => void agent.respond([{ interactionId, optionId: option.id }])}>{option.label}</button>
              ))}
            </div>
          </div>
        ))}
        {agent.error && <p className="form-error" role="alert">{agent.error.message}</p>}
        <div id="chat-bottom" />
      </div>
      {sendError && <p className="form-error chat-error" role="alert">{sendError}</p>}
      <form className="composer" onSubmit={send}>
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={8000} rows={3} placeholder="Ask a question or describe what you want to accomplish…" disabled={busy} />
        <div className="screenshot-attachments">
          <label className="quiet-button">
            Attach screenshots
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              disabled={busy}
              onChange={(event) => void selectScreenshots(event)}
              aria-label="Attach screenshots"
              hidden
            />
          </label>
          <span className="muted">PNG, JPEG, WebP. Up to 3 images, 2.8 MB combined. Avoid passwords and API keys.</span>
        </div>
        {screenshots.length > 0 && (
          <div className="screenshot-previews">
            {screenshots.map((screenshot) => (
              <div className="screenshot-preview" key={screenshot.id}>
                <img src={screenshot.previewUrl} alt={screenshot.name} style={{ width: 112, height: 84, objectFit: "contain", borderRadius: 8 }} />
                <span className="muted">{screenshot.name}</span>
                <button className="quiet-button" type="button" disabled={busy} onClick={() => setScreenshots((current) => current.filter((item) => item.id !== screenshot.id))}>Remove</button>
              </div>
            ))}
          </div>
        )}
        <div className="composer-footer">
          <span className="muted">Axiom explains its plan and asks before consequential actions.</span>
          <div className="button-row">
            {agent.status === "busy" && <button className="quiet-button" type="button" onClick={() => void agent.cancel()}>Stop</button>}
            <button className="quiet-button" type="button" disabled={!draft.trim() || screenshots.length > 0 || !durableConversationId || novaSending || novaPending} onClick={() => void sendToNova()}>{novaSending ? "Queuing Nova…" : "Ask Nova (ChatGPT)"}</button>
            <button className="primary-button" type="submit" disabled={busy || (!draft.trim() && screenshots.length === 0)}>Send message ↗</button>
          </div>
        </div>
      </form>
    </section>
  );
}

export function EngineeringDirectorApp() {
  const session = authClient.useSession();
  if (session.isPending) {
    return <div className="center-state"><span className="brand-mark"><img className="brand-symbol" src="/apprentice-mark.svg" alt="" /></span><p>Connecting your account…</p></div>;
  }
  if (!session.data?.user) return <AuthScreen />;
  return <WorkspaceDashboard email={session.data.user.email} />;
}
