"use client";

import { useEffect, useState } from "react";
import { authClient } from "../../lib/auth/client";

type CompanionDevice = {
  deviceId: string;
  displayName: string;
  createdAt: number;
  lastSeenAt: number | null;
  activeProjectCount: number;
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
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingDeviceId, setPendingDeviceId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function loadDevices(isRefresh = false) {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const result = await requestDeviceApi<{ devices: CompanionDevice[] }>(
        "/api/unreal/bridge/devices",
        tenantId,
      );
      setDevices(result.devices);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Device inventory could not be loaded.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    let active = true;
    if (!canManage || !tenantId) {
      setDevices([]);
      setLoading(false);
      return () => { active = false; };
    }
    setDevices([]);
    async function load() {
      setLoading(true);
      setError("");
      try {
        const result = await requestDeviceApi<{ devices: CompanionDevice[] }>(
          "/api/unreal/bridge/devices",
          tenantId,
        );
        if (active) setDevices(result.devices);
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Device inventory could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [tenantId, canManage]);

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
      setDevices((current) => current.filter((item) => item.deviceId !== device.deviceId));
      setNotice(`"${device.displayName}" has been revoked.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The companion device could not be revoked.");
    } finally {
      setPendingDeviceId("");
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
        Review paired local companions and revoke their project access. Pairing APIs are ready; the desktop companion and secure live connection are still under development.
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}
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
    </section>
  );
}
