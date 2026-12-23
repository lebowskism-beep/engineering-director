"use client";

import { useEffect, useRef, useState } from "react";
import { authClient } from "../../lib/auth/client";

type CompanionDevice = {
  deviceId: string;
  displayName: string;
  createdAt: number;
  lastSeenAt: number | null;
  activeProjectCount: number;
};

type CompanionProject = {
  projectId: string;
  deviceId: string;
  deviceName: string;
  displayName: string;
  registeredAt: number;
  activeGrantCount: number;
  discoveryGrantId: string | null;
};

type CompanionCommandResult = {
  displayName: string;
  fileVersion: number | null;
  engineAssociation: string | null;
  moduleNames: string[];
  pluginNames: string[];
  localProjectLinked: boolean;
  descriptorValidated: boolean;
  metadataOnly: boolean;
};

type CompanionCommand = {
  commandId: string;
  deviceId: string;
  projectId: string;
  grantId: string;
  operation: "project:discover";
  state: "pending" | "claimed" | "completed" | "failed" | "cancelled" | "expired";
  createdAt: number;
  expiresAt: number;
  finishedAt: number | null;
  attempt: number;
  result: CompanionCommandResult | null;
  failureCode: string | null;
  requestedBySubject: string;
  cancelledBySubject: string | null;
};

export function isCompanionCommandCancellable(command: Pick<CompanionCommand, "state">): boolean {
  return command.state === "pending" || command.state === "claimed";
}

type PairingMaterial = {
  sessionId: string;
  tenantId: string;
  pairingSecret: string;
  challenge: string;
  deviceName: string;
  expiresAt: number;
  expiresInSeconds: number;
};

async function requestDeviceApi<T>(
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
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? "The device request could not be completed.");
  return payload;
}

function formatDate(value: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function UnrealCompanionPanel({
  tenantId,
  canManage,
}: {
  tenantId: string;
  canManage: boolean;
}) {
  const [devices, setDevices] = useState<CompanionDevice[]>([]);
  const [projects, setProjects] = useState<CompanionProject[]>([]);
  const [commands, setCommands] = useState<CompanionCommand[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingDeviceId, setPendingDeviceId] = useState("");
  const [pendingGrantProjectId, setPendingGrantProjectId] = useState("");
  const [pendingCommandProjectId, setPendingCommandProjectId] = useState("");
  const [pendingCancelCommandId, setPendingCancelCommandId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [deviceName, setDeviceName] = useState("Unreal companion");
  const [startingPairing, setStartingPairing] = useState(false);
  const [pairingMaterial, setPairingMaterial] = useState<PairingMaterial | null>(null);
  const [pairingTenantId, setPairingTenantId] = useState("");
  const tenantRef = useRef(tenantId);
  tenantRef.current = tenantId;

  const visiblePairingMaterial = pairingTenantId === tenantId ? pairingMaterial : null;
  const pairingPayloadText = visiblePairingMaterial ? JSON.stringify(visiblePairingMaterial) : "";

  async function loadDevices(isRefresh = false) {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const [deviceResult, projectResult, commandResult] = await Promise.all([
        requestDeviceApi<{ devices: CompanionDevice[] }>("/api/unreal/bridge/devices", tenantId),
        requestDeviceApi<{ projects: CompanionProject[] }>("/api/unreal/bridge/projects", tenantId),
        requestDeviceApi<{ commands: CompanionCommand[] }>("/api/unreal/bridge/commands?limit=50", tenantId),
      ]);
      if (tenantRef.current === tenantId) {
        setDevices(deviceResult.devices);
        setProjects(projectResult.projects);
        setCommands(commandResult.commands);
      }
    } catch (reason) {
      if (tenantRef.current === tenantId) {
        setError(reason instanceof Error ? reason.message : "Device inventory could not be loaded.");
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    let active = true;
    if (!canManage || !tenantId) {
      setDevices([]);
      setProjects([]);
      setCommands([]);
      setPairingMaterial(null);
      setPairingTenantId("");
      setLoading(false);
      return () => { active = false; };
    }
    setDevices([]);
    setProjects([]);
    setCommands([]);
    setPairingMaterial(null);
    setPairingTenantId("");
    setNotice("");
    async function load() {
      setLoading(true);
      setError("");
      try {
        const [deviceResult, projectResult, commandResult] = await Promise.all([
          requestDeviceApi<{ devices: CompanionDevice[] }>("/api/unreal/bridge/devices", tenantId),
          requestDeviceApi<{ projects: CompanionProject[] }>("/api/unreal/bridge/projects", tenantId),
          requestDeviceApi<{ commands: CompanionCommand[] }>("/api/unreal/bridge/commands?limit=50", tenantId),
        ]);
        if (active) {
          setDevices(deviceResult.devices);
          setProjects(projectResult.projects);
          setCommands(commandResult.commands);
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Device inventory could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [tenantId, canManage]);


  async function startPairing() {
    if (deviceName.trim() !== deviceName || deviceName.length < 1 || deviceName.length > 80) {
      setError("Device name must be between 1 and 80 characters with no surrounding spaces.");
      return;
    }
    setStartingPairing(true);
    setError("");
    setNotice("");
    try {
      const material = await requestDeviceApi<PairingMaterial>(
        "/api/unreal/bridge/pairing/start",
        tenantId,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceName }),
        },
      );
      if (tenantRef.current !== tenantId) return;
      setPairingMaterial(material);
      setPairingTenantId(tenantId);
      setNotice("One-time pairing payload created. It expires in five minutes.");
    } catch (reason) {
      if (tenantRef.current === tenantId) {
        setError(reason instanceof Error ? reason.message : "A pairing session could not be created.");
      }
    } finally {
      setStartingPairing(false);
    }
  }

  async function copyPairingPayload() {
    if (!pairingPayloadText) return;
    try {
      await navigator.clipboard.writeText(pairingPayloadText);
      setNotice("One-time pairing payload copied. Paste it into the companion's hidden terminal prompt.");
    } catch {
      setNotice("Clipboard access is unavailable. Select and copy the payload from the field below.");
    }
  }

  async function revoke(device: CompanionDevice) {
    const confirmed = window.confirm(
      `Revoke "${device.displayName}"? It will lose access to all registered Unreal projects and grants in this organization.`,
    );
    if (!confirmed || pendingDeviceId) return;
    setPendingDeviceId(device.deviceId);
    setError("");
    setNotice("");
    try {
      await requestDeviceApi<{ revoked: boolean }>(
        "/api/unreal/bridge/devices/revoke",
        tenantId,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceId: device.deviceId }),
        },
      );
      if (tenantRef.current === tenantId) {
        setDevices((current) => current.filter((item) => item.deviceId !== device.deviceId));
        setProjects((current) => current.filter((item) => item.deviceId !== device.deviceId));
        setCommands((current) => current.filter((item) => item.deviceId !== device.deviceId));
        setNotice(`"${device.displayName}" has been revoked.`);
      }
    } catch (reason) {
      if (tenantRef.current === tenantId) {
        setError(reason instanceof Error ? reason.message : "The companion device could not be revoked.");
      }
    } finally {
      setPendingDeviceId("");
    }
  }

  async function changeDiscoveryGrant(project: CompanionProject) {
    if (pendingGrantProjectId) return;
    const revoking = project.discoveryGrantId !== null;
    if (revoking && !window.confirm(
      `Revoke read-only discovery access for "${project.displayName}"? The companion will no longer be authorized to inspect this project.`,
    )) return;

    setPendingGrantProjectId(project.projectId);
    setError("");
    setNotice("");
    try {
      if (revoking && project.discoveryGrantId) {
        await requestDeviceApi<{ revoked: boolean }>(
          "/api/unreal/bridge/projects/grants",
          tenantId,
          {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ projectId: project.projectId, grantId: project.discoveryGrantId }),
          },
        );
        if (tenantRef.current === tenantId) {
          setProjects((current) => current.map((item) => item.projectId === project.projectId
            ? { ...item, discoveryGrantId: null, activeGrantCount: Math.max(0, item.activeGrantCount - 1) }
            : item));
          setNotice(`Read-only discovery access revoked for "${project.displayName}".`);
        }
      } else {
        const result = await requestDeviceApi<{ granted: boolean; grantId: string }>(
          "/api/unreal/bridge/projects/grants",
          tenantId,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ projectId: project.projectId }),
          },
        );
        if (tenantRef.current === tenantId) {
          setProjects((current) => current.map((item) => item.projectId === project.projectId
            ? { ...item, discoveryGrantId: result.grantId, activeGrantCount: item.activeGrantCount + 1 }
            : item));
          setNotice(`Read-only discovery access granted to "${project.displayName}".`);
        }
      }
    } catch (reason) {
      if (tenantRef.current === tenantId) {
        setError(reason instanceof Error ? reason.message : "The project capability could not be changed.");
      }
    } finally {
      setPendingGrantProjectId("");
    }
  }

  async function queueDiscovery(project: CompanionProject) {
    if (!project.discoveryGrantId) {
      setError("Grant read-only discovery before queuing a command.");
      return;
    }
    if (pendingCommandProjectId) return;
    setPendingCommandProjectId(project.projectId);
    setError("");
    setNotice("");
    try {
      const result = await requestDeviceApi<{
        queued: boolean;
        commandId: string;
        expiresInMs: number;
      }>("/api/unreal/bridge/commands", tenantId, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.projectId,
          deviceId: project.deviceId,
          grantId: project.discoveryGrantId,
        }),
      });
      if (tenantRef.current === tenantId) {
        setNotice(
          `Queued read-only discovery command ${result.commandId}. On ${project.deviceName}, run: ed-unreal-companion poll --server-url <origin> --device-id ${project.deviceId}`,
        );
        await loadDevices(true);
      }
    } catch (reason) {
      if (tenantRef.current === tenantId) {
        setError(reason instanceof Error ? reason.message : "The discovery command could not be queued.");
      }
    } finally {
      setPendingCommandProjectId("");
    }
  }

  async function cancelCommand(command: CompanionCommand) {
    if (!isCompanionCommandCancellable(command)) return;
    if (pendingCancelCommandId) return;
    if (!window.confirm("Cancel this discovery command? A companion that has already claimed it will be unable to submit a valid result after cancellation.")) return;
    setPendingCancelCommandId(command.commandId);
    setError("");
    setNotice("");
    try {
      await requestDeviceApi<{ cancelled: boolean; commandId: string }>(
        "/api/unreal/bridge/commands",
        tenantId,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ commandId: command.commandId }),
        },
      );
      if (tenantRef.current === tenantId) {
        setNotice(`Discovery command ${command.commandId} was cancelled.`);
        await loadDevices(true);
      }
    } catch (reason) {
      if (tenantRef.current === tenantId) {
        setError(reason instanceof Error ? reason.message : "The discovery command could not be cancelled.");
      }
    } finally {
      setPendingCancelCommandId("");
    }
  }

  if (!canManage || !tenantId) return null;

  return (
    <section className="companion-panel" aria-labelledby="companion-panel-title">
      <div className="section-title">
        <div>
          <p className="eyebrow">LOCAL DEVELOPMENT BRIDGE</p>
          <h2 id="companion-panel-title">Unreal companion devices</h2>
        </div>
        <button className="quiet-button" type="button" onClick={() => void loadDevices(true)} disabled={loading || refreshing}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <p className="muted companion-description">
        Enroll paired devices, grant read-only project discovery, and queue signed local checks. The companion can poll and report metadata results; continuous Editor automation is still under development.
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}
      <div className="companion-pairing-controls">
        <label htmlFor="unreal-companion-name">New companion name</label>
        <div className="companion-pairing-row">
          <input
            id="unreal-companion-name"
            value={deviceName}
            maxLength={80}
            onChange={(event) => setDeviceName(event.target.value)}
            disabled={startingPairing}
            placeholder="Desktop companion"
          />
          <button className="primary-button" type="button" onClick={() => void startPairing()} disabled={startingPairing || deviceName.trim().length === 0}>
            {startingPairing ? "Creating…" : "Start pairing"}
          </button>
        </div>
      </div>
      {visiblePairingMaterial && (
        <div className="companion-pairing-material">
          <div>
            <strong>One-time pairing payload</strong>
            <span>Expires {formatDate(visiblePairingMaterial.expiresAt)}. Copy it now, then run the companion CLI.</span>
          </div>
          <textarea
            aria-label="One-time companion pairing payload"
            readOnly
            rows={3}
            value={pairingPayloadText}
            onFocus={(event) => event.currentTarget.select()}
          />
          <div className="companion-pairing-actions">
            <button className="quiet-button" type="button" onClick={() => void copyPairingPayload()}>Copy payload</button>
            <button className="quiet-button" type="button" onClick={() => { setPairingMaterial(null); setPairingTenantId(""); }}>Clear payload</button>
          </div>
          <code>ed-unreal-companion pair --server-url {typeof window === "undefined" ? "" : window.location.origin}</code>
        </div>
      )}
      {loading ? <p className="muted">Loading registered devices…</p> : devices.length === 0 ? (
        <div className="companion-empty">
          <strong>No paired companions</strong>
          <p className="muted">When a local companion is enrolled, it will appear here with its project access.</p>
        </div>
      ) : (
        <ul className="companion-device-list">
          {devices.map((device) => (
            <li className="companion-device" key={device.deviceId}>
              <div className="companion-device-copy">
                <strong>{device.displayName}</strong>
                <span>Device ID: {device.deviceId}</span>
                <span>Registered {formatDate(device.createdAt)}</span>
                <span>{device.lastSeenAt === null ? "Not connected yet" : `Last seen ${formatDate(device.lastSeenAt)}`}</span>
                <span>{device.activeProjectCount} active project{device.activeProjectCount === 1 ? "" : "s"}</span>
              </div>
              <button
                className="quiet-button danger-button"
                type="button"
                disabled={pendingDeviceId !== ""}
                onClick={() => void revoke(device)}
              >
                {pendingDeviceId === device.deviceId ? "Revoking…" : "Revoke"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="companion-project-section">
        <div className="section-title">
          <div>
            <p className="eyebrow">PROJECT INVENTORY</p>
            <h3>Registered Unreal projects</h3>
          </div>
        </div>
        <p className="muted companion-description">
          Registration stores project metadata only. Discovery is read-only and requires an active owner-granted capability. Commands expire after two minutes and never accept local paths or shell instructions.
        </p>
        {loading ? <p className="muted">Loading registered projects…</p> : projects.length === 0 ? (
          <div className="companion-empty">
            <strong>No registered Unreal projects</strong>
            <p className="muted">Use the local companion's register-project command to add a selected .uproject.</p>
          </div>
        ) : (
          <ul className="companion-device-list">
            {projects.map((project) => (
              <li className="companion-device" key={project.projectId}>
                <div className="companion-device-copy">
                  <strong>{project.displayName}</strong>
                  <span>Project ID: {project.projectId}</span>
                  <span>Device: {project.deviceName} ({project.deviceId})</span>
                  <span>Registered {formatDate(project.registeredAt)}</span>
                  <span>{project.activeGrantCount === 0 ? "No capabilities granted" : `${project.activeGrantCount} active capability grant${project.activeGrantCount === 1 ? "" : "s"}`}</span>
                  {project.discoveryGrantId ? <span>Read-only discovery grant ID: {project.discoveryGrantId}</span> : null}
                  {(() => {
                    const latestCommand = commands.find((command) => command.projectId === project.projectId);
                    if (!latestCommand) return null;
                    return (
                      <>
                        <span>Latest discovery command: {latestCommand.state} · {formatDate(latestCommand.createdAt)}</span>
                        {latestCommand.failureCode ? <span>Result: {latestCommand.failureCode}</span> : null}
                        {latestCommand.result ? (
                          <>
                            <span>Engine association: {latestCommand.result.engineAssociation ?? "not specified"} · File version: {latestCommand.result.fileVersion ?? "not specified"}</span>
                            <span>Modules ({latestCommand.result.moduleNames.length}): {latestCommand.result.moduleNames.join(", ") || "none declared"}</span>
                            <span>Plugins ({latestCommand.result.pluginNames.length}): {latestCommand.result.pluginNames.join(", ") || "none configured"}</span>
                          </>
                        ) : null}
                      </>
                    );
                  })()}
                  <span>{project.discoveryGrantId ? "Read-only discovery: enabled" : "Read-only discovery: disabled"}</span>
                </div>
                <div className="companion-project-actions">
                  {(() => {
                    const latestCommand = commands.find((command) => command.projectId === project.projectId);
                    if (!latestCommand || !isCompanionCommandCancellable(latestCommand)) return null;
                    return (
                      <button
                        className="quiet-button danger-button"
                        type="button"
                        disabled={pendingCancelCommandId !== ""}
                        onClick={() => void cancelCommand(latestCommand)}
                      >
                        {pendingCancelCommandId === latestCommand.commandId ? "Cancelling…" : "Cancel command"}
                      </button>
                    );
                  })()}
                  <button
                    className={project.discoveryGrantId ? "quiet-button danger-button" : "quiet-button"}
                    type="button"
                    disabled={pendingGrantProjectId !== "" || pendingCommandProjectId !== ""}
                    onClick={() => void changeDiscoveryGrant(project)}
                  >
                    {pendingGrantProjectId === project.projectId
                      ? "Updating…"
                      : project.discoveryGrantId ? "Revoke discovery" : "Grant read-only discovery"}
                  </button>
                  <button
                    className="quiet-button"
                    type="button"
                    disabled={!project.discoveryGrantId || pendingCommandProjectId !== "" || pendingGrantProjectId !== ""}
                    onClick={() => void queueDiscovery(project)}
                  >
                    {pendingCommandProjectId === project.projectId ? "Queuing…" : "Queue discovery"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
