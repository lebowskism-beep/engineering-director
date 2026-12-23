import type { DatabaseTransactionClient } from "./transaction.js";
import { isValidTenantId } from "./tenant-memberships.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const PUBLIC_KEY_PATTERN = /^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\s*$/;

export interface UnrealBridgeNonceInput {
  readonly deviceId: string;
  readonly nonce: string;
  readonly expiresAt: number;
}

export interface UnrealBridgeProjectGrantInput {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly projectId: string;
  readonly grantId: string;
}

function validUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** Resolve a paired device's public key under its active tenant membership. */
export async function findActiveUnrealBridgeDevicePublicKey(
  client: DatabaseTransactionClient,
  tenantId: string,
  deviceId: string,
  userSubject: string,
): Promise<string | null> {
  if (!isValidTenantId(tenantId) || !validUuid(deviceId) ||
      userSubject.length < 1 || userSubject.length > 255 || /[\u0000-\u001f\u007f]/.test(userSubject)) {
    throw new Error("Unreal bridge device lookup requires valid tenant, device, and user IDs.");
  }
  const result = await client.query(
    `SELECT device.public_key_pem AS "publicKeyPem"
     FROM app.unreal_bridge_devices AS device
     INNER JOIN app.tenants AS tenant
       ON tenant.id = device.tenant_id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = device.tenant_id
      AND membership.user_subject = device.user_subject
     WHERE device.tenant_id = $1::uuid
       AND device.id = $2::uuid
       AND device.user_subject = $3
       AND device.status = 'active'
       AND tenant.status = 'active'
       AND membership.status = 'active'
     LIMIT 1
     FOR SHARE OF device, tenant, membership`,
    [tenantId, deviceId, userSubject],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  if (typeof row.publicKeyPem !== "string" || !PUBLIC_KEY_PATTERN.test(row.publicKeyPem)) {
    throw new Error("Stored Unreal bridge public key is malformed.");
  }
  return row.publicKeyPem;
}


export interface ActiveUnrealBridgeDeviceIdentity {
  readonly publicKeyPem: string;
  readonly userSubject: string;
}

/** Resolve a paired device identity without requiring a browser user token. */
export async function findActiveUnrealBridgeDeviceIdentity(
  client: DatabaseTransactionClient,
  tenantId: string,
  deviceId: string,
): Promise<ActiveUnrealBridgeDeviceIdentity | null> {
  if (!isValidTenantId(tenantId) || !validUuid(deviceId)) {
    throw new Error("Unreal bridge device lookup requires valid tenant and device IDs.");
  }
  const result = await client.query(
    `SELECT device.public_key_pem AS "publicKeyPem",
            device.user_subject AS "userSubject"
     FROM app.unreal_bridge_devices AS device
     INNER JOIN app.tenants AS tenant
       ON tenant.id = device.tenant_id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = device.tenant_id
      AND membership.user_subject = device.user_subject
     WHERE device.tenant_id = $1::uuid
       AND device.id = $2::uuid
       AND device.status = 'active'
       AND tenant.status = 'active'
       AND membership.status = 'active'
     LIMIT 1`,
    [tenantId, deviceId],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  if (
    typeof row.publicKeyPem !== "string" ||
    !PUBLIC_KEY_PATTERN.test(row.publicKeyPem) ||
    typeof row.userSubject !== "string" ||
    row.userSubject.length < 1 ||
    row.userSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(row.userSubject)
  ) {
    throw new Error("Stored Unreal bridge device identity is malformed.");
  }
  return { publicKeyPem: row.publicKeyPem, userSubject: row.userSubject };
}


/** Record authenticated companion activity after signature and tenant checks succeed. */
export async function recordUnrealBridgeDeviceSeen(
  client: DatabaseTransactionClient,
  tenantId: string,
  deviceId: string,
): Promise<boolean> {
  if (!isValidTenantId(tenantId) || !validUuid(deviceId)) {
    throw new Error("Unreal bridge device heartbeat requires valid tenant and device IDs.");
  }
  const result = await client.query(
    `UPDATE app.unreal_bridge_devices AS device
     SET last_seen_at = now()
     FROM app.tenants AS tenant
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = tenant.id
     WHERE device.tenant_id = $1::uuid
       AND device.id = $2::uuid
       AND device.status = 'active'
       AND tenant.id = device.tenant_id
       AND tenant.status = 'active'
       AND membership.tenant_id = device.tenant_id
       AND membership.user_subject = device.user_subject
       AND membership.status = 'active'
     RETURNING device.id`,
    [tenantId, deviceId],
  );
  if (result.rowCount !== 1) {
    throw new Error("The authenticated Unreal bridge device is no longer active.");
  }
}
/** Register opaque project metadata for an active paired device. No local path is accepted. */
export async function registerUnrealBridgeProject(
  client: DatabaseTransactionClient,
  input: {
    readonly tenantId: string;
    readonly deviceId: string;
    readonly projectId: string;
    readonly displayName: string;
  },
): Promise<{ readonly projectId: string; readonly displayName: string } | null> {
  if (
    !isValidTenantId(input.tenantId) ||
    !validUuid(input.deviceId) ||
    !validUuid(input.projectId) ||
    input.displayName.trim() !== input.displayName ||
    input.displayName.length < 1 ||
    input.displayName.length > 160 ||
    /[\u0000-\u001f\u007f]/.test(input.displayName)
  ) {
    throw new Error("Unreal bridge project registration input is invalid.");
  }
  const result = await client.query(
    `INSERT INTO app.unreal_bridge_projects (
       id, tenant_id, device_id, display_name
     )
     SELECT $1::uuid, device.tenant_id, device.id, $4
     FROM app.unreal_bridge_devices AS device
     INNER JOIN app.tenants AS tenant
       ON tenant.id = device.tenant_id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = device.tenant_id
      AND membership.user_subject = device.user_subject
     WHERE device.tenant_id = $2::uuid
       AND device.id = $3::uuid
       AND device.status = 'active'
       AND tenant.status = 'active'
       AND membership.status = 'active'
     RETURNING id AS "projectId", display_name AS "displayName"`,
    [input.projectId, input.tenantId, input.deviceId, input.displayName],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  return result.rowCount === 1 &&
    typeof row?.projectId === "string" &&
    typeof row?.displayName === "string"
    ? { projectId: row.projectId, displayName: row.displayName }
    : null;
}

/**
 * Atomically claims a nonce. The composite primary key is the replay boundary
 * across concurrent workers and process restarts. A false result means replay.
 */
export async function consumeUnrealBridgeNonce(
  client: DatabaseTransactionClient,
  input: UnrealBridgeNonceInput,
): Promise<boolean> {
  if (
    !validUuid(input.deviceId) ||
    !NONCE_PATTERN.test(input.nonce) ||
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt <= Date.now()
  ) {
    throw new Error("Unreal bridge nonce claim is invalid or expired.");
  }
  const result = await client.query(
    `INSERT INTO app.unreal_bridge_request_nonces (device_id, nonce, expires_at)
     VALUES ($1::uuid, $2, to_timestamp($3::double precision / 1000.0))
     ON CONFLICT (device_id, nonce) DO NOTHING
     RETURNING device_id`,
    [input.deviceId, input.nonce, input.expiresAt],
  );
  return result.rowCount === 1 && result.rows.length === 1;
}

/** Check the exact tenant/device/project/grant tuple for read-only discovery. */
export async function hasActiveUnrealBridgeProjectDiscoveryGrant(
  client: DatabaseTransactionClient,
  input: UnrealBridgeProjectGrantInput,
): Promise<boolean> {
  if (
    !isValidTenantId(input.tenantId) ||
    !validUuid(input.deviceId) ||
    !validUuid(input.projectId) ||
    !validUuid(input.grantId)
  ) {
    throw new Error("Unreal bridge project authorization requires valid scoped IDs.");
  }
  const result = await client.query(
    `SELECT grant_record.id
     FROM app.unreal_bridge_project_grants AS grant_record
     INNER JOIN app.unreal_bridge_projects AS project
       ON project.tenant_id = grant_record.tenant_id
      AND project.id = grant_record.project_id
      AND project.device_id = grant_record.device_id
     INNER JOIN app.unreal_bridge_devices AS device
       ON device.tenant_id = project.tenant_id
      AND device.id = project.device_id
     INNER JOIN app.tenants AS tenant
       ON tenant.id = project.tenant_id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = device.tenant_id
      AND membership.user_subject = device.user_subject
     WHERE grant_record.tenant_id = $1::uuid
       AND grant_record.device_id = $2::uuid
       AND grant_record.project_id = $3::uuid
       AND grant_record.id = $4::uuid
       AND grant_record.capability = 'project:discover'
       AND grant_record.status = 'active'
       AND (grant_record.expires_at IS NULL OR grant_record.expires_at > now())
       AND project.status = 'active'
       AND device.status = 'active'
       AND tenant.status = 'active'
       AND membership.status = 'active'
     LIMIT 1
     FOR SHARE OF grant_record, project, device, tenant, membership`,
    [input.tenantId, input.deviceId, input.projectId, input.grantId],
  );
  return result.rowCount === 1 && result.rows.length === 1;
}


const MAX_UNREAL_BRIDGE_NONCE_PRUNE_BATCH = 5_000;

/**
 * Delete a bounded batch of expired replay-protection records.
 *
 * This is maintenance only: callers should run it periodically from a trusted
 * server-side maintenance task, not from a client request. SKIP LOCKED allows
 * multiple maintenance workers to prune concurrently without blocking active
 * authorization transactions.
 */
export async function pruneExpiredUnrealBridgeNonces(
  client: DatabaseTransactionClient,
  batchSize = 1_000,
): Promise<number> {
  if (
    !Number.isSafeInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > MAX_UNREAL_BRIDGE_NONCE_PRUNE_BATCH
  ) {
    throw new RangeError(
      `batchSize must be an integer between 1 and ${MAX_UNREAL_BRIDGE_NONCE_PRUNE_BATCH}.`,
    );
  }

  const result = await client.query(
    `WITH expired AS (
       SELECT device_id, nonce
       FROM app.unreal_bridge_request_nonces
       WHERE expires_at <= now()
       ORDER BY expires_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT $1
     )
     DELETE FROM app.unreal_bridge_request_nonces AS nonce_record
     USING expired
     WHERE nonce_record.device_id = expired.device_id
       AND nonce_record.nonce = expired.nonce
     RETURNING nonce_record.device_id`,
    [batchSize],
  );
  return result.rowCount ?? result.rows.length;
}


/**
 * Revoke a paired device and all project grants in one transaction.
 * The caller must enforce active tenant owner/admin membership.
 */
export async function revokeUnrealBridgeDevice(
  client: DatabaseTransactionClient,
  tenantId: string,
  deviceId: string,
): Promise<boolean> {
  if (!isValidTenantId(tenantId) || !validUuid(deviceId)) {
    throw new Error("Unreal bridge device revocation requires valid tenant and device IDs.");
  }

  const result = await client.query(
    `WITH revoked_device AS (
       UPDATE app.unreal_bridge_devices
       SET status = 'revoked', revoked_at = now()
       WHERE tenant_id = $1::uuid
         AND id = $2::uuid
         AND status = 'active'
       RETURNING tenant_id, id
     ),
     revoked_projects AS (
       UPDATE app.unreal_bridge_projects AS project
       SET status = 'revoked', revoked_at = now()
       FROM revoked_device AS device
       WHERE project.tenant_id = device.tenant_id
         AND project.device_id = device.id
         AND project.status = 'active'
       RETURNING project.tenant_id, project.id, project.device_id
     ),
     revoked_grants AS (
       UPDATE app.unreal_bridge_project_grants AS grant_record
       SET status = 'revoked', revoked_at = now()
       FROM revoked_projects AS project
       WHERE grant_record.tenant_id = project.tenant_id
         AND grant_record.project_id = project.id
         AND grant_record.device_id = project.device_id
         AND grant_record.status = 'active'
       RETURNING grant_record.id
     )
     SELECT device.id
     FROM revoked_device AS device
     WHERE (SELECT count(*) FROM revoked_projects) >= 0
       AND (SELECT count(*) FROM revoked_grants) >= 0`,
    [tenantId, deviceId],
  );
  return result.rowCount === 1 && result.rows.length === 1;
}


export interface UnrealBridgeDeviceSummary {
  readonly deviceId: string;
  readonly displayName: string;
  readonly createdAt: number;
  readonly lastSeenAt: number | null;
  readonly activeProjectCount: number;
}

/** List a bounded inventory of active companion devices in one tenant. */
export async function listActiveUnrealBridgeDevices(
  client: DatabaseTransactionClient,
  tenantId: string,
): Promise<readonly UnrealBridgeDeviceSummary[]> {
  if (!isValidTenantId(tenantId)) {
    throw new Error("Unreal bridge device inventory requires a valid tenant ID.");
  }

  const result = await client.query(
    `SELECT device.id AS "deviceId",
            device.display_name AS "displayName",
            (extract(epoch FROM device.created_at) * 1000)::bigint AS "createdAt",
            CASE WHEN device.last_seen_at IS NULL THEN NULL
                 ELSE (extract(epoch FROM device.last_seen_at) * 1000)::bigint
            END AS "lastSeenAt",
            (SELECT count(*)::integer
             FROM app.unreal_bridge_projects AS project
             WHERE project.tenant_id = device.tenant_id
               AND project.device_id = device.id
               AND project.status = 'active') AS "activeProjectCount"
     FROM app.unreal_bridge_devices AS device
     INNER JOIN app.tenants AS tenant
       ON tenant.id = device.tenant_id
     WHERE device.tenant_id = $1::uuid
       AND device.status = 'active'
       AND tenant.status = 'active'
     ORDER BY device.created_at DESC, device.id
     LIMIT 100`,
    [tenantId],
  );

  return result.rows.map((raw) => {
    const row = raw as Record<string, unknown>;
    const createdAt = Number(row.createdAt);
    const lastSeenAt = row.lastSeenAt === null ? null : Number(row.lastSeenAt);
    if (
      typeof row.deviceId !== "string" ||
      !validUuid(row.deviceId) ||
      typeof row.displayName !== "string" ||
      row.displayName.length < 1 ||
      row.displayName.length > 80 ||
      !Number.isSafeInteger(createdAt) ||
      (lastSeenAt !== null && !Number.isSafeInteger(lastSeenAt)) ||
      !Number.isInteger(row.activeProjectCount) ||
      (row.activeProjectCount as number) < 0
    ) {
      throw new Error("Stored Unreal bridge device inventory is malformed.");
    }
    return {
      deviceId: row.deviceId,
      displayName: row.displayName,
      createdAt,
      lastSeenAt,
      activeProjectCount: row.activeProjectCount as number,
    };
  });
}

export interface UnrealBridgeProjectSummary {
  readonly projectId: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly displayName: string;
  readonly registeredAt: number;
  readonly activeGrantCount: number;
  readonly discoveryGrantId: string | null;
}

/** List bounded active project metadata for tenant owners and admins. */
export async function listActiveUnrealBridgeProjects(
  client: DatabaseTransactionClient,
  tenantId: string,
): Promise<readonly UnrealBridgeProjectSummary[]> {
  if (!isValidTenantId(tenantId)) {
    throw new Error("Unreal bridge project inventory requires a valid tenant ID.");
  }

  const result = await client.query(
    `SELECT project.id AS "projectId",
            project.device_id AS "deviceId",
            device.display_name AS "deviceName",
            project.display_name AS "displayName",
            (extract(epoch FROM project.registered_at) * 1000)::bigint AS "registeredAt",
            (SELECT count(*)::integer
             FROM app.unreal_bridge_project_grants AS grant_record
             WHERE grant_record.tenant_id = project.tenant_id
               AND grant_record.project_id = project.id
               AND grant_record.device_id = project.device_id
               AND grant_record.status = 'active'
               AND (grant_record.expires_at IS NULL OR grant_record.expires_at > now())) AS "activeGrantCount",
            (SELECT grant_record.id
             FROM app.unreal_bridge_project_grants AS grant_record
             WHERE grant_record.tenant_id = project.tenant_id
               AND grant_record.project_id = project.id
               AND grant_record.device_id = project.device_id
               AND grant_record.capability = 'project:discover'
               AND grant_record.status = 'active'
               AND (grant_record.expires_at IS NULL OR grant_record.expires_at > now())
             ORDER BY grant_record.created_at DESC
             LIMIT 1) AS "discoveryGrantId"
     FROM app.unreal_bridge_projects AS project
     INNER JOIN app.unreal_bridge_devices AS device
       ON device.tenant_id = project.tenant_id
      AND device.id = project.device_id
     INNER JOIN app.tenants AS tenant
       ON tenant.id = project.tenant_id
     WHERE project.tenant_id = $1::uuid
       AND project.status = 'active'
       AND device.status = 'active'
       AND tenant.status = 'active'
     ORDER BY project.registered_at DESC, project.id
     LIMIT 200`,
    [tenantId],
  );

  return result.rows.map((raw) => {
    const row = raw as Record<string, unknown>;
    const registeredAt = Number(row.registeredAt);
    if (
      typeof row.projectId !== "string" ||
      !validUuid(row.projectId) ||
      typeof row.deviceId !== "string" ||
      !validUuid(row.deviceId) ||
      typeof row.deviceName !== "string" ||
      row.deviceName.length < 1 ||
      row.deviceName.length > 80 ||
      typeof row.displayName !== "string" ||
      row.displayName.length < 1 ||
      row.displayName.length > 160 ||
      !Number.isSafeInteger(registeredAt) ||
      !Number.isInteger(row.activeGrantCount) ||
      (row.activeGrantCount as number) < 0 ||
      (row.discoveryGrantId !== null &&
        (typeof row.discoveryGrantId !== "string" || !validUuid(row.discoveryGrantId)))
    ) {
      throw new Error("Stored Unreal bridge project inventory is malformed.");
    }
    return {
      projectId: row.projectId,
      deviceId: row.deviceId,
      deviceName: row.deviceName,
      displayName: row.displayName,
      registeredAt,
      activeGrantCount: row.activeGrantCount as number,
      discoveryGrantId: row.discoveryGrantId as string | null,
    };
  });
}


export interface GrantUnrealBridgeProjectDiscoveryInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly grantId: string;
  readonly grantedBySubject: string;
}

/**
 * Create or return the single active read-only discovery grant.
 * The project/device/membership rows are locked before the grant is changed.
 * This helper must run inside the caller's database transaction.
 */
export async function grantUnrealBridgeProjectDiscovery(
  client: DatabaseTransactionClient,
  input: GrantUnrealBridgeProjectDiscoveryInput,
): Promise<string | null> {
  if (
    !isValidTenantId(input.tenantId) ||
    !validUuid(input.projectId) ||
    !validUuid(input.grantId) ||
    input.grantedBySubject.length < 1 ||
    input.grantedBySubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.grantedBySubject)
  ) {
    throw new Error("Unreal bridge discovery grant input is invalid.");
  }

  const scope = await client.query(
    `SELECT project.device_id
     FROM app.unreal_bridge_projects AS project
     INNER JOIN app.unreal_bridge_devices AS device
       ON device.tenant_id = project.tenant_id
      AND device.id = project.device_id
     INNER JOIN app.tenants AS tenant
       ON tenant.id = project.tenant_id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = device.tenant_id
      AND membership.user_subject = $3
     WHERE project.tenant_id = $1::uuid
       AND project.id = $2::uuid
       AND project.status = 'active'
       AND device.status = 'active'
       AND tenant.status = 'active'
       AND membership.status = 'active'
       AND membership.role IN ('owner', 'admin')
     LIMIT 1
     FOR UPDATE OF project, device, tenant, membership`,
    [input.tenantId, input.projectId, input.grantedBySubject],
  );
  if (scope.rowCount !== 1) return null;

  await client.query(
    `UPDATE app.unreal_bridge_project_grants
     SET status = 'revoked', revoked_at = now()
     WHERE tenant_id = $1::uuid
       AND project_id = $2::uuid
       AND capability = 'project:discover'
       AND status = 'active'
       AND expires_at IS NOT NULL
       AND expires_at <= now()`,
    [input.tenantId, input.projectId],
  );

  const inserted = await client.query(
    `INSERT INTO app.unreal_bridge_project_grants (
       id, tenant_id, project_id, device_id, capability, granted_by_subject
     )
     SELECT $1::uuid, project.tenant_id, project.id, project.device_id,
            'project:discover', $4
     FROM app.unreal_bridge_projects AS project
     WHERE project.tenant_id = $2::uuid
       AND project.id = $3::uuid
       AND project.status = 'active'
     ON CONFLICT (tenant_id, project_id, device_id, capability)
       WHERE status = 'active'
     DO NOTHING
     RETURNING id`,
    [input.grantId, input.tenantId, input.projectId, input.grantedBySubject],
  );
  if (inserted.rowCount === 1) {
    const row = inserted.rows[0] as Record<string, unknown>;
    if (typeof row.id !== "string" || !validUuid(row.id)) {
      throw new Error("Stored Unreal bridge grant ID is malformed.");
    }
    return row.id;
  }

  const existing = await client.query(
    `SELECT id
     FROM app.unreal_bridge_project_grants
     WHERE tenant_id = $1::uuid
       AND project_id = $2::uuid
       AND capability = 'project:discover'
       AND status = 'active'
       AND (expires_at IS NULL OR expires_at > now())
     LIMIT 1`,
    [input.tenantId, input.projectId],
  );
  const row = existing.rows[0] as Record<string, unknown> | undefined;
  return typeof row?.id === "string" && validUuid(row.id) ? row.id : null;
}

/** Revoke only the selected active discovery grant in the selected tenant. */
export async function revokeUnrealBridgeProjectDiscovery(
  client: DatabaseTransactionClient,
  tenantId: string,
  projectId: string,
  grantId: string,
  revokedBySubject: string,
): Promise<boolean> {
  if (
    !isValidTenantId(tenantId) ||
    !validUuid(projectId) ||
    !validUuid(grantId) ||
    revokedBySubject.length < 1 ||
    revokedBySubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(revokedBySubject)
  ) {
    throw new Error("Unreal bridge discovery revocation input is invalid.");
  }
  const result = await client.query(
    `UPDATE app.unreal_bridge_project_grants AS grant_record
     SET status = 'revoked', revoked_at = now()
     FROM app.unreal_bridge_projects AS project
     INNER JOIN app.unreal_bridge_devices AS device
       ON device.tenant_id = project.tenant_id
      AND device.id = project.device_id
     INNER JOIN app.tenants AS tenant
       ON tenant.id = project.tenant_id
     INNER JOIN app.tenant_memberships AS membership
       ON membership.tenant_id = tenant.id
      AND membership.user_subject = $4
     WHERE grant_record.tenant_id = $1::uuid
       AND grant_record.project_id = $2::uuid
       AND grant_record.id = $3::uuid
       AND grant_record.capability = 'project:discover'
       AND grant_record.status = 'active'
       AND project.tenant_id = grant_record.tenant_id
       AND project.id = grant_record.project_id
       AND project.device_id = grant_record.device_id
       AND project.status = 'active'
       AND device.status = 'active'
       AND tenant.status = 'active'
       AND membership.status = 'active'
       AND membership.role IN ('owner', 'admin')
     RETURNING grant_record.id`,
    [tenantId, projectId, grantId, revokedBySubject],
  );
  return result.rowCount === 1 && result.rows.length === 1;
}

export interface UnrealBridgeDiscoveredProject {
  readonly projectId: string;
  readonly deviceId: string;
  readonly displayName: string;
  readonly registeredAt: number;
}

/** Return only the metadata for a project registered by this active paired device. */
export async function findActiveUnrealBridgeProjectForDevice(
  client: DatabaseTransactionClient,
  tenantId: string,
  deviceId: string,
  projectId: string,
): Promise<UnrealBridgeDiscoveredProject | null> {
  if (!isValidTenantId(tenantId) || !validUuid(deviceId) || !validUuid(projectId)) {
    throw new Error("Unreal bridge project discovery requires valid scoped IDs.");
  }

  const result = await client.query(
    `SELECT project.id AS "projectId",
            device.id AS "deviceId",
            project.display_name AS "displayName",
            (extract(epoch FROM project.registered_at) * 1000)::bigint AS "registeredAt"
     FROM app.unreal_bridge_projects AS project
     INNER JOIN app.unreal_bridge_devices AS device
       ON device.tenant_id = project.tenant_id
      AND device.id = project.device_id
     INNER JOIN app.tenants AS tenant
       ON tenant.id = project.tenant_id
     WHERE project.tenant_id = $1::uuid
       AND project.id = $2::uuid
       AND device.id = $3::uuid
       AND project.status = 'active'
       AND device.status = 'active'
       AND tenant.status = 'active'
     LIMIT 1`,
    [tenantId, projectId, deviceId],
  );
  if (result.rowCount !== 1 || result.rows.length !== 1) return null;

  const row = result.rows[0] as Record<string, unknown>;
  const registeredAt = Number(row.registeredAt);
  if (
    typeof row.projectId !== "string" ||
    !validUuid(row.projectId) ||
    typeof row.deviceId !== "string" ||
    !validUuid(row.deviceId) ||
    typeof row.displayName !== "string" ||
    row.displayName.length < 1 ||
    row.displayName.length > 160 ||
    /[\u0000-\u001f\u007f]/.test(row.displayName) ||
    !Number.isSafeInteger(registeredAt) ||
    registeredAt < 1
  ) {
    throw new Error("Stored Unreal bridge project metadata is malformed.");
  }
  return {
    projectId: row.projectId,
    deviceId: row.deviceId,
    displayName: row.displayName,
    registeredAt,
  };
}
