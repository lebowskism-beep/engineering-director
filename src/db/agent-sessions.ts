import { randomUUID } from "node:crypto";
import { findActiveTenantMembership, isValidTenantId } from "./tenant-memberships.js";
import type { DatabaseTransactionClient } from "./transaction.js";

export type AgentSessionRegistryErrorCode =
  | "invalid_input"
  | "not_authorized"
  | "workspace_not_found"
  | "workspace_unavailable"
  | "session_conflict"
  | "storage_invariant";

export class AgentSessionRegistryError extends Error {
  constructor(
    readonly code: AgentSessionRegistryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AgentSessionRegistryError";
  }
}

export interface RegisterAgentSessionInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  eveSessionId: string;
  tenantPrincipalId: string;
}

export interface RegisteredAgentSession {
  id: string;
  tenantId: string;
  workspaceId: string;
  eveSessionId: string;
  userSubject: string;
  tenantPrincipalId: string;
  status: "active";
  created: boolean;
}

interface WorkspaceStatusRow {
  status: string;
}

interface AgentSessionRow {
  id: string;
  workspaceId: string;
  createdBySubject: string;
  tenantPrincipalId: string;
  status: string;
}

function validateText(value: string, name: string, maxLength: number): void {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > maxLength ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new AgentSessionRegistryError("invalid_input", `${name} is invalid.`);
  }
}

/**
 * Registers an Eve session against one tenant-owned workspace.
 *
 * Call after Eve has created the session and inside the corresponding authenticated transaction.
 * Tenant, user, and principal identity must come from verified route auth;
 * the model must never supply them.
 */
export async function registerAgentSession(
  client: DatabaseTransactionClient,
  input: RegisterAgentSessionInput,
): Promise<RegisteredAgentSession> {
  if (!isValidTenantId(input.tenantId) || !isValidTenantId(input.workspaceId)) {
    throw new AgentSessionRegistryError("invalid_input", "Tenant or workspace ID is invalid.");
  }
  validateText(input.userSubject, "userSubject", 255);
  validateText(input.eveSessionId, "eveSessionId", 255);
  validateText(input.tenantPrincipalId, "tenantPrincipalId", 600);

  const expectedPrincipalId = `${input.tenantId}:${input.userSubject}`;
  if (input.tenantPrincipalId !== expectedPrincipalId) {
    throw new AgentSessionRegistryError(
      "not_authorized",
      "The Eve principal does not match the verified tenant user.",
    );
  }

  const membership = await findActiveTenantMembership(
    client,
    input.tenantId,
    input.userSubject,
  );
  if (!membership) {
    throw new AgentSessionRegistryError(
      "not_authorized",
      "An active tenant membership is required to register this session.",
    );
  }

  const workspaceResult = await client.query(
    `SELECT status
     FROM app.workspaces
     WHERE tenant_id = $1::uuid
       AND id = $2::uuid
`,
    [input.tenantId, input.workspaceId],
  );
  const workspace = workspaceResult.rows[0] as WorkspaceStatusRow | undefined;
  if (!workspace) {
    throw new AgentSessionRegistryError("workspace_not_found", "Workspace does not exist.");
  }
  if (workspace.status !== "active") {
    throw new AgentSessionRegistryError(
      "workspace_unavailable",
      "Only an active workspace can receive a new agent session.",
    );
  }

  const sessionId = randomUUID();
  const inserted = await client.query(
    `INSERT INTO app.agent_sessions (
       id, tenant_id, workspace_id, eve_session_id,
       created_by_subject, tenant_principal_id, status
     ) VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4, $5, $6, 'active'
     )
     ON CONFLICT (tenant_id, eve_session_id) DO NOTHING
     RETURNING id`,
    [
      sessionId,
      input.tenantId,
      input.workspaceId,
      input.eveSessionId,
      input.userSubject,
      input.tenantPrincipalId,
    ],
  );
  const created = inserted.rowCount === 1;

  const existingResult = await client.query(
    `SELECT
       id,
       workspace_id AS "workspaceId",
       created_by_subject AS "createdBySubject",
       tenant_principal_id AS "tenantPrincipalId",
       status
     FROM app.agent_sessions
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
     FOR UPDATE`,
    [input.tenantId, input.eveSessionId],
  );
  const session = existingResult.rows[0] as AgentSessionRow | undefined;
  if (!session) {
    throw new AgentSessionRegistryError(
      "storage_invariant",
      "Agent session registration could not be read back.",
    );
  }

  if (created && session.id !== sessionId) {
    throw new AgentSessionRegistryError(
      "storage_invariant",
      "The newly registered session ID did not match its database record.",
    );
  }

  if (
    session.workspaceId !== input.workspaceId ||
    session.createdBySubject !== input.userSubject ||
    session.tenantPrincipalId !== input.tenantPrincipalId
  ) {
    throw new AgentSessionRegistryError(
      "session_conflict",
      "This Eve session is already bound to a different workspace or user.",
    );
  }
  if (session.status !== "active") {
    throw new AgentSessionRegistryError(
      "session_conflict",
      "A closed or revoked Eve session cannot be reactivated.",
    );
  }

  if (created) {
    await client.query(
      `INSERT INTO app.audit_events (
         tenant_id, actor_subject, session_id, workspace_id, event_type, details
       ) VALUES (
         $1::uuid, $2, $3::uuid, $4::uuid, 'session.registered',
         jsonb_build_object('eveSessionId', $5::text)
       )`,
      [
        input.tenantId,
        input.userSubject,
        session.id,
        input.workspaceId,
        input.eveSessionId,
      ],
    );
  }

  return {
    id: session.id,
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    eveSessionId: input.eveSessionId,
    userSubject: input.userSubject,
    tenantPrincipalId: input.tenantPrincipalId,
    status: "active",
    created,
  };
}

export interface FindRegisteredAgentSessionInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  eveSessionId: string;
}

/**
 * Resolves the trusted database session record for the current Eve session.
 * This is required before writing a workspace operation to the durable ledger.
 */
export async function findRegisteredAgentSession(
  client: DatabaseTransactionClient,
  input: FindRegisteredAgentSessionInput,
): Promise<{ id: string } | null> {
  if (!isValidTenantId(input.tenantId) || !isValidTenantId(input.workspaceId)) {
    throw new AgentSessionRegistryError("invalid_input", "Tenant or workspace ID is invalid.");
  }
  validateText(input.userSubject, "userSubject", 255);
  validateText(input.eveSessionId, "eveSessionId", 255);

  const result = await client.query(
    `SELECT id
     FROM app.agent_sessions
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND eve_session_id = $3
       AND created_by_subject = $4
       AND status = 'active'
     FOR SHARE`,
    [input.tenantId, input.workspaceId, input.eveSessionId, input.userSubject],
  );
  const row = result.rows[0] as { id?: unknown } | undefined;
  if (!row) return null;
  if (typeof row.id !== "string" || !isValidTenantId(row.id)) {
    throw new AgentSessionRegistryError("storage_invariant", "Registered agent session returned an invalid ID.");
  }
  return { id: row.id };
}
