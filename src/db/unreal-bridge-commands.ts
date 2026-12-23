import type { DatabaseTransactionClient } from "./transaction.js";
import { isValidTenantId } from "./tenant-memberships.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RESULT_BYTES = 64 * 1024;
const MAX_ACTIVE_COMMANDS_PER_DEVICE = 10;
const MAX_COMMAND_TTL_MS = 10 * 60 * 1000;
const MAX_LEASE_MS = 60 * 1000;

function validUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export interface UnrealBridgeCommandInput {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly projectId: string;
  readonly grantId: string;
  readonly commandId: string;
  readonly requestedBySubject: string;
  readonly expiresAt: number;
}

export interface UnrealBridgeClaimedCommand {
  readonly commandId: string;
  readonly projectId: string;
  readonly grantId: string;
  readonly operation: "project:discover";
  readonly expiresAt: number;
  readonly attempt: number;
}

/** Enqueue one short-lived read-only discovery command under owner/admin scope. */
export async function enqueueUnrealBridgeDiscoveryCommand(
  client: DatabaseTransactionClient,
  input: UnrealBridgeCommandInput,
  now = Date.now(),
): Promise<string | null> {
  if (
    !isValidTenantId(input.tenantId) ||
    !validUuid(input.deviceId) ||
    !validUuid(input.projectId) ||
    !validUuid(input.grantId) ||
    !validUuid(input.commandId) ||
    input.requestedBySubject.length < 1 ||
    input.requestedBySubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.requestedBySubject) ||
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt <= now ||
    input.expiresAt > now + MAX_COMMAND_TTL_MS
  ) {
    throw new Error("Unreal bridge command input is invalid.");
  }

  const scope = await client.query(
    `SELECT project.id
     FROM app.unreal_bridge_projects AS project
     INNER JOIN app.unreal_bridge_devices AS device
       ON device.tenant_id = project.tenant_id AND device.id = project.device_id
     INNER JOIN app.tenants AS tenant ON tenant.id = project.tenant_id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = tenant.id AND membership.user_subject = $5
     INNER JOIN app.unreal_bridge_project_grants AS grant_record
       ON grant_record.tenant_id = project.tenant_id
      AND grant_record.project_id = project.id
      AND grant_record.device_id = device.id
     WHERE project.tenant_id = $1::uuid
       AND project.id = $2::uuid
       AND device.id = $3::uuid
       AND grant_record.id = $4::uuid
       AND grant_record.capability = 'project:discover'
       AND grant_record.status = 'active'
       AND (grant_record.expires_at IS NULL OR grant_record.expires_at > now())
       AND project.status = 'active'
       AND device.status = 'active'
       AND tenant.status = 'active'
       AND membership.status = 'active'
       AND membership.role IN ('owner', 'admin')
     LIMIT 1
     FOR UPDATE OF project, device, tenant, membership, grant_record`,
    [input.tenantId, input.projectId, input.deviceId, input.grantId, input.requestedBySubject],
  );
  if (scope.rowCount !== 1) return null;

  const active = await client.query(
    `SELECT count(*)::integer AS count
     FROM app.unreal_bridge_commands
     WHERE tenant_id = $1::uuid
       AND device_id = $2::uuid
       AND state IN ('pending', 'claimed')
       AND expires_at > now()`,
    [input.tenantId, input.deviceId],
  );
  const activeCountValue = (active.rows[0] as Record<string, unknown> | undefined)?.count;
  const activeCount = typeof activeCountValue === "number"
    ? activeCountValue
    : typeof activeCountValue === "string" && /^\d+$/.test(activeCountValue)
      ? Number(activeCountValue)
      : Number.NaN;
  if (active.rowCount !== 1 || !Number.isSafeInteger(activeCount) || activeCount < 0 ||
      activeCount >= MAX_ACTIVE_COMMANDS_PER_DEVICE) return null;

  const inserted = await client.query(
    `INSERT INTO app.unreal_bridge_commands (
       id, tenant_id, device_id, project_id, grant_id, requested_by_subject, operation, expires_at
     ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
               'project:discover', to_timestamp($7::double precision / 1000.0))
     RETURNING id`,
    [
      input.commandId, input.tenantId, input.deviceId, input.projectId, input.grantId,
      input.requestedBySubject, input.expiresAt,
    ],
  );
  const row = inserted.rows[0] as Record<string, unknown> | undefined;
  return inserted.rowCount === 1 && typeof row?.id === "string" && validUuid(row.id)
    ? row.id
    : null;
}

/** Claim at most one pending or lease-expired command for this authenticated device. */
export async function claimUnrealBridgeCommand(
  client: DatabaseTransactionClient,
  tenantId: string,
  deviceId: string,
  leaseMs = 30_000,
): Promise<UnrealBridgeClaimedCommand | null> {
  if (!isValidTenantId(tenantId) || !validUuid(deviceId) ||
      !Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > MAX_LEASE_MS) {
    throw new Error("Unreal bridge command claim scope or lease is invalid.");
  }

  await client.query(
    `UPDATE app.unreal_bridge_commands
     SET state = 'expired', lease_expires_at = NULL, finished_at = now()
     WHERE tenant_id = $1::uuid AND device_id = $2::uuid
       AND state IN ('pending', 'claimed') AND expires_at <= now()`,
    [tenantId, deviceId],
  );

  await client.query(
    `UPDATE app.unreal_bridge_commands
     SET state = 'expired', lease_expires_at = NULL, finished_at = now()
     WHERE tenant_id = $1::uuid AND device_id = $2::uuid
       AND state = 'claimed' AND attempts >= 5 AND lease_expires_at <= now()`,
    [tenantId, deviceId],
  );

  const result = await client.query(
    `WITH candidate AS (
       SELECT command.id
       FROM app.unreal_bridge_commands AS command
       INNER JOIN app.unreal_bridge_projects AS project
         ON project.tenant_id = command.tenant_id
        AND project.id = command.project_id
        AND project.device_id = command.device_id
       INNER JOIN app.unreal_bridge_devices AS device
         ON device.tenant_id = command.tenant_id AND device.id = command.device_id
       INNER JOIN app.tenants AS tenant ON tenant.id = command.tenant_id
       INNER JOIN app.unreal_bridge_project_grants AS grant_record
         ON grant_record.tenant_id = command.tenant_id
        AND grant_record.id = command.grant_id
        AND grant_record.project_id = command.project_id
        AND grant_record.device_id = command.device_id
       INNER JOIN app.tenant_memberships AS membership
         ON membership.tenant_id = device.tenant_id
        AND membership.user_subject = device.user_subject
       WHERE command.tenant_id = $1::uuid
         AND command.device_id = $2::uuid
         AND command.expires_at > now()
         AND command.attempts < 5
         AND (command.state = 'pending'
           OR (command.state = 'claimed' AND command.lease_expires_at <= now()))
         AND project.status = 'active'
         AND device.status = 'active'
         AND tenant.status = 'active'
         AND membership.status = 'active'
         AND grant_record.status = 'active'
         AND grant_record.capability = 'project:discover'
         AND (grant_record.expires_at IS NULL OR grant_record.expires_at > now())
       ORDER BY command.created_at, command.id
       LIMIT 1
       FOR UPDATE OF command, project, device, tenant, grant_record, membership SKIP LOCKED
     )
     UPDATE app.unreal_bridge_commands AS command
     SET state = 'claimed',
         claimed_at = now(),
         lease_expires_at = now() + ($3::double precision * interval '1 millisecond'),
         attempts = command.attempts + 1
     FROM candidate
     WHERE command.id = candidate.id
     RETURNING command.id AS "commandId",
               command.project_id AS "projectId",
               command.grant_id AS "grantId",
               command.operation,
               (extract(epoch FROM command.expires_at) * 1000)::bigint AS "expiresAt",
               command.attempts AS attempt`,
    [tenantId, deviceId, leaseMs],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  const expiresAt = Number(row.expiresAt);
  if (
    typeof row.commandId !== "string" || !validUuid(row.commandId) ||
    typeof row.projectId !== "string" || !validUuid(row.projectId) ||
    typeof row.grantId !== "string" || !validUuid(row.grantId) ||
    row.operation !== "project:discover" ||
    !Number.isSafeInteger(expiresAt) ||
    !Number.isInteger(row.attempt) || (row.attempt as number) < 1 || (row.attempt as number) > 5
  ) throw new Error("Stored Unreal bridge command is malformed.");
  return {
    commandId: row.commandId,
    projectId: row.projectId,
    grantId: row.grantId,
    operation: "project:discover",
    expiresAt,
    attempt: row.attempt as number,
  };
}

/** Cancel a queued command under the active owner/admin tenant membership. */
export async function cancelUnrealBridgeCommand(
  client: DatabaseTransactionClient,
  tenantId: string,
  commandId: string,
  requestedBySubject: string,
): Promise<boolean> {
  if (!isValidTenantId(tenantId) || !validUuid(commandId) ||
      requestedBySubject.length < 1 || requestedBySubject.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(requestedBySubject)) {
    throw new Error("Unreal bridge command cancellation input is invalid.");
  }
  const result = await client.query(
    `UPDATE app.unreal_bridge_commands AS command
     SET state = 'cancelled', lease_expires_at = NULL, finished_at = now(),
         cancelled_by_subject = $3
     FROM app.tenant_memberships AS membership
     INNER JOIN app.tenants AS tenant ON tenant.id = membership.tenant_id
     WHERE command.tenant_id = $1::uuid
       AND command.id = $2::uuid
       AND command.state IN ('pending', 'claimed')
       AND membership.tenant_id = command.tenant_id
       AND membership.user_subject = $3
       AND membership.status = 'active'
       AND membership.role IN ('owner', 'admin')
       AND tenant.status = 'active'
     RETURNING command.id`,
    [tenantId, commandId, requestedBySubject],
  );
  return result.rowCount === 1;
}

/** Complete or fail a command only while its device lease and grant remain active. */
export async function finishUnrealBridgeCommand(
  client: DatabaseTransactionClient,
  tenantId: string,
  deviceId: string,
  commandId: string,
  projectId: string,
  grantId: string,
  outcome: { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly failureCode: string },
): Promise<boolean> {
  if (!isValidTenantId(tenantId) || !validUuid(deviceId) || !validUuid(commandId) ||
      !validUuid(projectId) || !validUuid(grantId)) {
    throw new Error("Unreal bridge command completion scope is invalid.");
  }
  let resultJson: string | null = null;
  let failureCode: string | null = null;
  if (outcome.ok) {
    const encodedResult = JSON.stringify(outcome.result);
    if (typeof encodedResult !== "string" ||
        new TextEncoder().encode(encodedResult).byteLength > MAX_RESULT_BYTES) {
      throw new Error("Unreal bridge command result exceeds the size limit.");
    }
    resultJson = encodedResult;
    JSON.parse(resultJson);
  } else {
    failureCode = outcome.failureCode;
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(failureCode)) {
      throw new Error("Unreal bridge command failure code is invalid.");
    }
  }
  const result = await client.query(
    `UPDATE app.unreal_bridge_commands AS command
     SET state = $6,
         lease_expires_at = NULL,
         finished_at = now(),
         result = $7::jsonb,
         failure_code = $8
     FROM app.unreal_bridge_projects AS project
     INNER JOIN app.unreal_bridge_devices AS device
       ON device.tenant_id = project.tenant_id AND device.id = project.device_id
     INNER JOIN app.tenants AS tenant ON tenant.id = project.tenant_id
     INNER JOIN app.unreal_bridge_project_grants AS grant_record
       ON grant_record.tenant_id = project.tenant_id
      AND grant_record.project_id = project.id
      AND grant_record.device_id = device.id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = device.tenant_id
      AND membership.user_subject = device.user_subject
     WHERE command.tenant_id = $1::uuid
       AND command.device_id = $2::uuid
       AND command.id = $3::uuid
       AND command.project_id = $4::uuid
       AND command.grant_id = $5::uuid
       AND command.state = 'claimed'
       AND command.lease_expires_at > now()
       AND command.expires_at > now()
       AND project.tenant_id = command.tenant_id
       AND project.id = command.project_id
       AND device.id = command.device_id
       AND grant_record.id = command.grant_id
       AND grant_record.status = 'active'
       AND grant_record.capability = 'project:discover'
       AND (grant_record.expires_at IS NULL OR grant_record.expires_at > now())
       AND project.status = 'active'
       AND device.status = 'active'
       AND tenant.status = 'active'
       AND membership.status = 'active'
     RETURNING command.id`,
    [tenantId, deviceId, commandId, projectId, grantId, outcome.ok ? "completed" : "failed", resultJson, failureCode],
  );
  return result.rowCount === 1;
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStoredDiscoveryResult(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const keys = [
    "displayName", "fileVersion", "engineAssociation", "moduleNames", "pluginNames",
    "localProjectLinked", "descriptorValidated", "metadataOnly",
  ];
  if (Object.keys(value).length !== keys.length || Object.keys(value).some((key) => !keys.includes(key))) return null;
  if (typeof value.displayName !== "string" || value.displayName.trim() !== value.displayName ||
      value.displayName.length < 1 || value.displayName.length > 160 ||
      /[\\u0000-\\u001f\\u007f]/.test(value.displayName) ||
      !(value.fileVersion === null ||
        (typeof value.fileVersion === "number" && Number.isSafeInteger(value.fileVersion) && value.fileVersion > 0)) ||
      !(value.engineAssociation === null ||
        (typeof value.engineAssociation === "string" && value.engineAssociation.trim() === value.engineAssociation &&
         value.engineAssociation.length <= 128 && !/[\\u0000-\\u001f\\u007f]/.test(value.engineAssociation))) ||
      !Array.isArray(value.moduleNames) || !Array.isArray(value.pluginNames) ||
      value.moduleNames.length > 64 || value.pluginNames.length > 64 ||
      [...value.moduleNames, ...value.pluginNames].some((name) =>
        typeof name !== "string" || name.length < 1 || name.length > 80 || !/^[A-Za-z0-9_.-]+$/.test(name)
      ) ||
      value.localProjectLinked !== true || value.descriptorValidated !== true || value.metadataOnly !== true) {
    return null;
  }
  return value;
}

export interface UnrealBridgeCommandSummary {
  readonly commandId: string;
  readonly deviceId: string;
  readonly projectId: string;
  readonly grantId: string;
  readonly operation: "project:discover";
  readonly state: "pending" | "claimed" | "completed" | "failed" | "cancelled" | "expired";
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly finishedAt: number | null;
  readonly attempt: number;
  readonly result: unknown | null;
  readonly failureCode: string | null;
  readonly requestedBySubject: string;
  readonly cancelledBySubject: string | null;
}

/** List a bounded command history only for an active tenant owner/admin. */
export async function listUnrealBridgeCommands(
  client: DatabaseTransactionClient,
  tenantId: string,
  requestedBySubject: string,
  projectId?: string,
  limit = 20,
): Promise<readonly UnrealBridgeCommandSummary[] | null> {
  if (!isValidTenantId(tenantId) ||
      requestedBySubject.length < 1 ||
      requestedBySubject.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(requestedBySubject) ||
      (projectId !== undefined && !validUuid(projectId)) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("Unreal bridge command history scope is invalid.");
  }
  const manager = await client.query(
    `SELECT membership.user_subject
     FROM app.tenant_memberships AS membership
     INNER JOIN app.tenants AS tenant ON tenant.id = membership.tenant_id
     WHERE membership.tenant_id = $1::uuid
       AND membership.user_subject = $2
       AND membership.status = 'active'
       AND membership.role IN ('owner', 'admin')
       AND tenant.status = 'active'
     LIMIT 1
     FOR SHARE OF membership, tenant`,
    [tenantId, requestedBySubject],
  );
  if (manager.rowCount !== 1) return null;

  const result = await client.query(
    `SELECT command.id, command.device_id, command.project_id, command.grant_id,
            command.operation, command.state,
            floor(extract(epoch FROM command.created_at) * 1000)::bigint AS created_at_ms,
            floor(extract(epoch FROM command.expires_at) * 1000)::bigint AS expires_at_ms,
            CASE WHEN command.finished_at IS NULL THEN NULL
              ELSE floor(extract(epoch FROM command.finished_at) * 1000)::bigint END AS finished_at_ms,
            command.attempt, command.result, command.failure_code,
            command.requested_by_subject, command.cancelled_by_subject
     FROM app.unreal_bridge_commands AS command
     WHERE command.tenant_id = $1::uuid
       AND ($3::uuid IS NULL OR command.project_id = $3::uuid)
     ORDER BY command.created_at DESC, command.id DESC
     LIMIT $4`,
    [tenantId, requestedBySubject, projectId ?? null, limit],
  );
  return result.rows.map((raw) => {
    const row = raw as Record<string, unknown>;
    const state = row.state;
    if (state !== "pending" && state !== "claimed" && state !== "completed" &&
        state !== "failed" && state !== "cancelled" && state !== "expired") {
      throw new Error("Unreal bridge command history returned an invalid state.");
    }
    if (typeof row.id !== "string" || !validUuid(row.id) ||
        typeof row.device_id !== "string" || !validUuid(row.device_id) ||
        typeof row.project_id !== "string" || !validUuid(row.project_id) ||
        typeof row.grant_id !== "string" || !validUuid(row.grant_id) ||
        row.operation !== "project:discover" ||
        typeof row.requested_by_subject !== "string") {
      throw new Error("Unreal bridge command history returned invalid identifiers.");
    }
    const createdAt = Number(row.created_at_ms);
    const expiresAt = Number(row.expires_at_ms);
    const finishedAt = row.finished_at_ms === null ? null : Number(row.finished_at_ms);
    const attempt = Number(row.attempt);
    const failureCode = typeof row.failure_code === "string" ? row.failure_code : null;
    const cancelledBySubject = typeof row.cancelled_by_subject === "string" ? row.cancelled_by_subject : null;
    const resultValue = row.result ?? null;
    const discoveryResult = resultValue === null ? null : parseStoredDiscoveryResult(resultValue);
    if (!Number.isSafeInteger(createdAt) || !Number.isSafeInteger(expiresAt) ||
        (finishedAt !== null && !Number.isSafeInteger(finishedAt)) ||
        !Number.isSafeInteger(attempt) || attempt < 0 || attempt > 5 ||
        row.requested_by_subject.length < 1 || row.requested_by_subject.length > 255 ||
        /[\\u0000-\\u001f\\u007f]/.test(row.requested_by_subject) ||
        (resultValue !== null && discoveryResult === null) ||
        (state === "completed" && (discoveryResult === null || failureCode !== null)) ||
        (state === "failed" && (discoveryResult !== null || !failureCode || !/^[a-z][a-z0-9_]{0,63}$/.test(failureCode))) ||
        (state !== "completed" && state !== "failed" && (discoveryResult !== null || failureCode !== null)) ||
        (state === "cancelled" ? cancelledBySubject === null : cancelledBySubject !== null)) {
      throw new Error("Unreal bridge command history returned invalid timestamps, actors, or result metadata.");
    }
    return {
      commandId: row.id,
      deviceId: row.device_id,
      projectId: row.project_id,
      grantId: row.grant_id,
      operation: "project:discover",
      state,
      createdAt,
      expiresAt,
      finishedAt,
      attempt,
      result: discoveryResult,
      failureCode,
      requestedBySubject: row.requested_by_subject,
      cancelledBySubject,
    };
  });
}
