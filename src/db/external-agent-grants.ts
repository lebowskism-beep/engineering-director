import { randomUUID } from "node:crypto";
import type { DatabaseTransactionClient } from "./transaction.js";
import { isValidTenantId } from "./tenant-memberships.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const EXTERNAL_AGENT_CAPABILITIES = [
  "project.read",
  "task.read",
  "artifact.read",
  "patch.submit",
  "project.control",
  "nova.chat",
] as const;
export type ExternalAgentCapability = (typeof EXTERNAL_AGENT_CAPABILITIES)[number];

export interface ExternalAgentGrant {
  grantId: string;
  tenantId: string;
  workspaceId: string;
  oauthClientId: string;
  capabilities: ExternalAgentCapability[];
  grantedBySubject: string;
  expiresAt: number;
  revokedAt: number | null;
}

function validateIdentity(input: {
  tenantId: string;
  workspaceId: string;
  actorSubject: string;
  oauthClientId: string;
}): void {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    input.actorSubject.length < 1 ||
    input.actorSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.actorSubject) ||
    input.oauthClientId.length < 1 ||
    input.oauthClientId.length > 255 ||
    input.oauthClientId !== input.oauthClientId.trim() ||
    /[\u0000-\u001f\u007f]/.test(input.oauthClientId)
  ) {
    throw new Error("External-agent grant identity is invalid.");
  }
}

function validateCapabilities(values: readonly string[]): ExternalAgentCapability[] {
  if (
    values.length < 1 ||
    values.length > EXTERNAL_AGENT_CAPABILITIES.length ||
    new Set(values).size !== values.length ||
    values.some((value) => !EXTERNAL_AGENT_CAPABILITIES.includes(value as ExternalAgentCapability))
  ) {
    throw new Error("External-agent grant capabilities are invalid.");
  }
  return [...values] as ExternalAgentCapability[];
}

export async function createExternalAgentGrant(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    actorSubject: string;
    oauthClientId: string;
    capabilities: readonly string[];
    expiresInMs?: number;
  },
): Promise<ExternalAgentGrant> {
  validateIdentity(input);
  const capabilities = validateCapabilities(input.capabilities);
  const expiresInMs = input.expiresInMs ?? 30 * 24 * 60 * 60 * 1000;
  if (!Number.isSafeInteger(expiresInMs) || expiresInMs < 60_000 || expiresInMs > 90 * 24 * 60 * 60 * 1000) {
    throw new Error("External-agent grant expiry must be between one minute and 90 days.");
  }

  const grantId = randomUUID();
  const result = await client.query(
    `INSERT INTO app.external_agent_grants (
       id, tenant_id, workspace_id, oauth_client_id, capabilities,
       granted_by_subject, expires_at
     ) VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4, $5::text[], $6,
       now() + ($7::bigint * interval '1 millisecond')
     )
     RETURNING id::text AS "grantId",
       tenant_id::text AS "tenantId", workspace_id::text AS "workspaceId",
       oauth_client_id AS "oauthClientId", capabilities,
       granted_by_subject AS "grantedBySubject",
       floor(extract(epoch FROM expires_at) * 1000)::bigint AS "expiresAt",
       NULL::bigint AS "revokedAt"`,
    [grantId, input.tenantId, input.workspaceId, input.oauthClientId, capabilities, input.actorSubject, expiresInMs],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  const expiresAt = Number(row?.expiresAt);
  if (result.rowCount !== 1 || row?.grantId !== grantId || !Number.isSafeInteger(expiresAt)) {
    throw new Error("External-agent grant could not be recorded.");
  }
  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details, occurred_at
     ) VALUES ($1::uuid, $2, $3::uuid, 'external_agent.grant_created', $4::jsonb, now())`,
    [input.tenantId, input.actorSubject, input.workspaceId, JSON.stringify({
      grantId, oauthClientId: input.oauthClientId, capabilities, expiresAt,
    })],
  );
  return {
    grantId, tenantId: input.tenantId, workspaceId: input.workspaceId,
    oauthClientId: input.oauthClientId, capabilities,
    grantedBySubject: input.actorSubject, expiresAt, revokedAt: null,
  };
}

export async function revokeExternalAgentGrant(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; actorSubject: string; grantId: string },
): Promise<boolean> {
  if (
    !isValidTenantId(input.tenantId) ||
    !isValidTenantId(input.workspaceId) ||
    !UUID_PATTERN.test(input.grantId) ||
    input.actorSubject.length < 1 ||
    input.actorSubject.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(input.actorSubject)
  ) {
    throw new Error("External-agent grant revocation identity is invalid.");
  }
  const result = await client.query(
    `UPDATE app.external_agent_grants
     SET revoked_at = now()
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND id = $3::uuid AND granted_by_subject = $4
       AND revoked_at IS NULL AND expires_at > now()
     RETURNING oauth_client_id AS "oauthClientId", capabilities`,
    [input.tenantId, input.workspaceId, input.grantId, input.actorSubject],
  );
  if (result.rowCount !== 1) return false;
  const row = result.rows[0] as Record<string, unknown>;
  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details, occurred_at
     ) VALUES ($1::uuid, $2, $3::uuid, 'external_agent.grant_revoked', $4::jsonb, now())`,
    [input.tenantId, input.actorSubject, input.workspaceId, JSON.stringify({
      grantId: input.grantId, oauthClientId: row.oauthClientId,
      capabilities: row.capabilities,
    })],
  );
  return true;
}

export async function hasActiveExternalAgentGrant(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    workspaceId: string;
    actorSubject: string;
    oauthClientId: string;
    capability: ExternalAgentCapability;
  },
): Promise<boolean> {
  validateIdentity(input);
  if (!EXTERNAL_AGENT_CAPABILITIES.includes(input.capability)) {
    throw new Error("External-agent capability is invalid.");
  }
  const result = await client.query(
    `SELECT 1
     FROM app.external_agent_grants
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND granted_by_subject = $3 AND oauth_client_id = $4
       AND $5 = ANY(capabilities)
       AND revoked_at IS NULL AND expires_at > now()
     LIMIT 1`,
    [input.tenantId, input.workspaceId, input.actorSubject, input.oauthClientId, input.capability],
  );
  return result.rowCount === 1;
}

export async function listExternalAgentGrants(
  client: DatabaseTransactionClient,
  input: { tenantId: string; workspaceId: string; actorSubject: string },
): Promise<ExternalAgentGrant[]> {
  if (!isValidTenantId(input.tenantId) || !isValidTenantId(input.workspaceId) ||
      input.actorSubject.length < 1 || input.actorSubject.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(input.actorSubject)) {
    throw new Error("External-agent grant listing identity is invalid.");
  }
  const result = await client.query(
    `SELECT id::text AS "grantId", tenant_id::text AS "tenantId",
       workspace_id::text AS "workspaceId", oauth_client_id AS "oauthClientId",
       capabilities, granted_by_subject AS "grantedBySubject",
       floor(extract(epoch FROM expires_at) * 1000)::bigint AS "expiresAt",
       CASE WHEN revoked_at IS NULL THEN NULL
         ELSE floor(extract(epoch FROM revoked_at) * 1000)::bigint END AS "revokedAt"
     FROM app.external_agent_grants
     WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
       AND granted_by_subject = $3
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
    [input.tenantId, input.workspaceId, input.actorSubject],
  );
  return result.rows.map((value) => {
    const row = value as Record<string, unknown>;
    return {
      grantId: String(row.grantId), tenantId: String(row.tenantId),
      workspaceId: String(row.workspaceId), oauthClientId: String(row.oauthClientId),
      capabilities: validateCapabilities(row.capabilities as string[]),
      grantedBySubject: String(row.grantedBySubject),
      expiresAt: Number(row.expiresAt),
      revokedAt: row.revokedAt === null ? null : Number(row.revokedAt),
    };
  });
}
