#!/usr/bin/env node
import process from "node:process";

const baseUrl = (process.env.ED_BASE_URL ?? "").replace(/\/+$/, "");
const token = process.env.ED_ACCESS_TOKEN ?? "";
const requestedTenant = process.env.ED_TENANT_ID ?? "";
const requestedWorkspace = process.env.ED_WORKSPACE_ID ?? "";
const timeoutMs = 12_000;
const results = [];
let blocked = false;

function record(name, status, detail) {
  results.push({ name, status, detail });
  const mark = status === "PASS" ? "PASS" : status === "WARN" ? "WARN" : status === "BLOCKED" ? "BLOCKED" : "FAIL";
  console.log(`[${mark}] ${name}: ${detail}`);
}

async function request(path, { bearer = true, tenantId, workspaceId, body } = {}) {
  const headers = { Accept: "application/json" };
  if (bearer && token) headers.Authorization = `Bearer ${token}`;
  if (tenantId) headers["x-engineering-director-tenant"] = tenantId;
  if (workspaceId) headers["x-engineering-director-workspace"] = workspaceId;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    credentials: "omit",
    redirect: "error",
  });
  let payload = null;
  try { payload = await response.json(); } catch { /* status remains useful */ }
  return { response, payload };
}

function isPrivateNoStore(response) {
  const value = response.headers.get("cache-control") ?? "";
  return /private/i.test(value) && /no-store/i.test(value);
}

if (!baseUrl || !/^https:\/\//i.test(baseUrl)) {
  console.error("Set ED_BASE_URL to the HTTPS Preview origin.");
  process.exit(2);
}

console.log("Engineering Director Preview API smoke test");
console.log(`Target: ${new URL(baseUrl).origin}`);
console.log("Mode: read-only; no model generation or data mutation");
console.log("");

try {
  for (const [name, path] of [
    ["Unauthenticated tenant access is rejected", "/api/tenants"],
    ["Unauthenticated model-preference access is rejected", "/api/preferences/model"],
  ]) {
    const { response } = await request(path, { bearer: false });
    record(name, response.status === 401 ? "PASS" : "FAIL", `HTTP ${response.status}; expected 401`);
  }

  if (!token) throw new Error("Authenticated checks require ED_ACCESS_TOKEN; unauthenticated authorization checks above can still run without it.");

  const tenantResult = await request("/api/tenants");
  const tenants = tenantResult.payload?.tenants;
  const tenantId = requestedTenant || (Array.isArray(tenants) ? tenants[0]?.tenantId : "");
  const tenantsOk = tenantResult.response.status === 200 &&
    Array.isArray(tenants) &&
    tenants.every((item) => typeof item.tenantId === "string" && typeof item.name === "string");
  record(
    "Authenticated tenant listing",
    tenantsOk ? "PASS" : "FAIL",
    `HTTP ${tenantResult.response.status}; ${Array.isArray(tenants) ? tenants.length : "no"} tenant records`,
  );
  if (tenantsOk) {
    record("Tenant response is private/no-store", isPrivateNoStore(tenantResult.response) ? "PASS" : "FAIL",
      tenantResult.response.headers.get("cache-control") ?? "Cache-Control missing");
  }
  if (!tenantsOk || !tenantId) throw new Error("Cannot continue without an authenticated tenant response and tenant scope.");
  if (requestedTenant && !tenants.some((item) => item.tenantId === requestedTenant)) {
    throw new Error("ED_TENANT_ID is not present in the authenticated tenant list.");
  }

  const workspaceResult = await request("/api/workspaces", { tenantId });
  const workspaces = workspaceResult.payload?.workspaces;
  const workspaceId = requestedWorkspace || (Array.isArray(workspaces) ? workspaces[0]?.workspaceId : "");
  const workspacesOk = workspaceResult.response.status === 200 && Array.isArray(workspaces) &&
    workspaces.every((item) => typeof item.workspaceId === "string" && item.tenantId === tenantId);
  record(
    "Tenant-scoped workspace listing",
    workspacesOk ? "PASS" : "FAIL",
    `HTTP ${workspaceResult.response.status}; ${Array.isArray(workspaces) ? workspaces.length : "no"} workspace records`,
  );
  if (!workspacesOk) throw new Error("Workspace listing failed or returned a workspace outside the selected tenant; later scoped checks were skipped.");
  record("Workspace response is private/no-store", isPrivateNoStore(workspaceResult.response) ? "PASS" : "FAIL",
    workspaceResult.response.headers.get("cache-control") ?? "Cache-Control missing");
  if (requestedWorkspace && !workspaces.some((item) => item.workspaceId === requestedWorkspace)) {
    throw new Error("ED_WORKSPACE_ID is not in the selected tenant's workspace list.");
  }

  const preferenceResult = await request("/api/preferences/model");
  const preferenceOk = preferenceResult.response.status === 200 &&
    typeof preferenceResult.payload?.modelId === "string" &&
    typeof preferenceResult.payload?.defaultModelId === "string";
  record("Authenticated model-preference read", preferenceOk ? "PASS" : "FAIL",
    `HTTP ${preferenceResult.response.status}${preferenceOk ? "; model preference returned" : ""}`);

  const localResult = await request("/api/local-model/status", { tenantId });
  if (localResult.response.status === 200 && typeof localResult.payload?.available === "boolean") {
    record("Local-model status endpoint", "PASS",
      `HTTP 200; mode=${String(localResult.payload.mode)}; available=${String(localResult.payload.available)}`);
  } else if (localResult.response.status === 503) {
    record("Local-model status endpoint", "WARN", "HTTP 503; runtime unavailable or configuration could not be verified");
  } else {
    record("Local-model status endpoint", "FAIL", `HTTP ${localResult.response.status}; unexpected response shape`);
  }

  if (workspaceId) {
    record("Workspace scope selected", "PASS", "A workspace belonging to the authenticated tenant was selected.");
  } else {
    record("Workspace scope selected", "WARN", "No active workspace exists; workspace-dependent checks were skipped.");
  }
} catch (error) {
  blocked = true;
  record("Remaining smoke checks", "BLOCKED", error instanceof Error ? error.message : "Test interrupted.");
}

console.log("");
const passed = results.filter((item) => item.status === "PASS").length;
const warned = results.filter((item) => item.status === "WARN").length;
const failed = results.filter((item) => item.status === "FAIL").length;
console.log(`Summary: ${passed} passed, ${warned} warnings, ${failed} failed, ${blocked ? 1 : 0} blocked`);
if (failed > 0) process.exitCode = 1;
else if (blocked) process.exitCode = 2;
