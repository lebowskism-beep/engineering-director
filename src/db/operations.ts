import { randomUUID } from "node:crypto";
import {
  findActiveTenantMembership,
  isValidTenantId,
} from "./tenant-memberships.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MAX_LEASE_MS = 5 * 60 * 1000;
const MIN_LEASE_MS = 1_000;

export type OperationTerminalStatus = "succeeded" | "failed" | "cancelled";

export type OperationClaimResult =
  | {
      status: "claimed";
      operationId: string;
      fencingToken: string;
      leaseExpiresAt: string;
    }
  | { status: "already_running"; operationId: string }
  | { status: "terminal"; operationId: string; terminalStatus: OperationTerminalStatus; resultRef?: Record<string, unknown> | null }
  | { status: "needs_reconciliation"; operationId: string | null }
  | { status: "workspace_busy" }
  | { status: "workspace_quarantined" };

export class OperationClaimError extends Error {
  constructor(
    readonly code:
      | "invalid_input"
      | "not_authorized"
      | "workspace_not_found"
      | "approval_not_valid"
      | "idempotency_conflict"
      | "operation_state_conflict",
    message: string,
  ) {
    super(message);
    this.name = "OperationClaimError";
  }
}

export interface ClaimOperationInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  sessionId?: string | null;
  operationKey: string;
  payloadHash: string;
  kind: string;
  approvalId?: string | null;
  leaseDurationMs?: number;
}

interface WorkspaceRow {
  status: string;
  activeOperationId: string | null;
  leaseValid: boolean | null;
}

interface ExistingOperationRow {
  id: string;
  payloadHash: string;
  status: string;
  approvalId: string | null;
  resultRef: Record<string, unknown> | null;
  kind: string;
  sessionId: string | null;
  initiatedBySubject: string;
}

interface LeaseRow {
  fencingToken: string;
  leaseExpiresAt: string;
}

function requireUuid(value: string, name: string): void {
  if (!isValidTenantId(value)) {
    throw new OperationClaimError("invalid_input", `${name} must be a valid UUID.`);
  }
}

function validateInput(input: ClaimOperationInput): number {
  requireUuid(input.tenantId, "tenantId");
  requireUuid(input.workspaceId, "workspaceId");
  const approvalRequired = input.approvalId !== undefined && input.approvalId !== null;
  if (approvalRequired) {
    requireUuid(input.approvalId!, "approvalId");
  } else if (!["write_workspace_file", "stage_repository_file", "workspace_snapshot", "workspace_restore"].includes(input.kind)) {
    throw new OperationClaimError(
      "invalid_input",
      "This operation kind requires an explicit human approval record.",
    );
  }
  if (input.sessionId) requireUuid(input.sessionId, "sessionId");

  if (input.userSubject.length < 1 || input.userSubject.length > 255) {
    throw new OperationClaimError("invalid_input", "userSubject is invalid.");
  }
  if (input.operationKey.length < 1 || input.operationKey.length > 200) {
    throw new OperationClaimError("invalid_input", "operationKey is invalid.");
  }
  if (!SHA256_PATTERN.test(input.payloadHash)) {
    throw new OperationClaimError("invalid_input", "payloadHash must be a lowercase SHA-256 digest.");
  }
  if (input.kind.length < 1 || input.kind.length > 100) {
    throw new OperationClaimError("invalid_input", "kind is invalid.");
  }

  const leaseDurationMs = input.leaseDurationMs ?? 60_000;
  if (
    !Number.isInteger(leaseDurationMs) ||
    leaseDurationMs < MIN_LEASE_MS ||
    leaseDurationMs > MAX_LEASE_MS
  ) {
    throw new OperationClaimError(
      "invalid_input",
      `leaseDurationMs must be between ${MIN_LEASE_MS} and ${MAX_LEASE_MS}.`,
    );
  }
  return leaseDurationMs;
}

async function quarantineWorkspace(
  client: DatabaseTransactionClient,
  tenantId: string,
  workspaceId: string,
  operationId: string | null,
  actorSubject: string,
): Promise<void> {
  if (operationId) {
    await client.query(
      `UPDATE app.operations
       SET status = 'needs_reconciliation',
           error_code = 'lease_expired_requires_reconciliation',
           updated_at = now()
       WHERE tenant_id = $1::uuid
         AND id = $2::uuid
         AND status = 'running'`,
      [tenantId, operationId],
    );
  }

  await client.query(
    `UPDATE app.workspaces
     SET status = 'quarantined',
         active_operation_id = NULL,
         lease_expires_at = NULL,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND id = $2::uuid`,
    [tenantId, workspaceId],
  );
  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details
     ) VALUES (
       $1::uuid, $2, $3::uuid, 'workspace.quarantined',
       jsonb_build_object('reason', 'expired_lease_requires_reconciliation',
                          'operationId', $4)
     )`,
    [tenantId, actorSubject, workspaceId, operationId],
  );
}

/**
 * Claims a workspace writer slot. Call inside the corresponding authenticated transaction.
 *
 * The workspace row is locked before idempotency/approval checks. A new
 * fencing token is allocated in the same transaction as the operation record.
 * An expired lease is quarantined, never silently reassigned: an old worker
 * may still be alive outside the database.
 */
export async function claimOperation(
  client: DatabaseTransactionClient,
  input: ClaimOperationInput,
): Promise<OperationClaimResult> {
  const leaseDurationMs = validateInput(input);

  const membership = await findActiveTenantMembership(
    client,
    input.tenantId,
    input.userSubject,
  );
  if (!membership || membership.role === "viewer") {
    throw new OperationClaimError(
      "not_authorized",
      "An active workspace member with write access is required.",
    );
  }

  const workspaceResult = await client.query(
    `SELECT
       status,
       active_operation_id AS "activeOperationId",
       (lease_expires_at > now()) AS "leaseValid"
     FROM app.workspaces
     WHERE tenant_id = $1::uuid
       AND id = $2::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId],
  );
  const workspace = workspaceResult.rows[0] as WorkspaceRow | undefined;
  if (!workspace) {
    throw new OperationClaimError("workspace_not_found", "Workspace does not exist.");
  }
  if (workspace.status !== "active") {
    return { status: "workspace_quarantined" };
  }

  const existingResult = await client.query(
    `SELECT
       id,
       payload_hash AS "payloadHash",
       status,
       approval_id AS "approvalId",
       result_ref AS "resultRef",
       kind,
       session_id AS "sessionId",
       initiated_by_subject AS "initiatedBySubject"
     FROM app.operations
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND operation_key = $3
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, input.operationKey],
  );
  const existing = existingResult.rows[0] as ExistingOperationRow | undefined;

  if (existing && existing.payloadHash !== input.payloadHash) {
    throw new OperationClaimError(
      "idempotency_conflict",
      "This operation key is already bound to a different payload.",
    );
  }
  if (existing && existing.approvalId !== (input.approvalId ?? null)) {
    throw new OperationClaimError(
      "idempotency_conflict",
      "This operation key is already bound to a different approval.",
    );
  }
  if (
    existing &&
    (existing.kind !== input.kind ||
      existing.sessionId !== (input.sessionId ?? null) ||
      existing.initiatedBySubject !== input.userSubject)
  ) {
    throw new OperationClaimError(
      "idempotency_conflict",
      "This operation key is already bound to a different actor, session, or operation kind.",
    );
  }

  if (workspace.activeOperationId && !workspace.leaseValid) {
    await quarantineWorkspace(
      client,
      input.tenantId,
      input.workspaceId,
      workspace.activeOperationId,
      input.userSubject,
    );
    return {
      status: "needs_reconciliation",
      operationId: workspace.activeOperationId,
    };
  }

  if (
    existing &&
    ["succeeded", "failed", "cancelled"].includes(existing.status)
  ) {
    return {
      status: "terminal",
      operationId: existing.id,
      terminalStatus: existing.status as OperationTerminalStatus,
      ...(existing.resultRef ? { resultRef: existing.resultRef } : {}),
    };
  }
  if (existing?.status === "needs_reconciliation") {
    return { status: "needs_reconciliation", operationId: existing.id };
  }

  if (workspace.activeOperationId) {
    if (
      existing &&
      existing.id === workspace.activeOperationId &&
      existing.status === "running"
    ) {
      return { status: "already_running", operationId: existing.id };
    }
    return { status: "workspace_busy" };
  }

  if (existing?.status === "running") {
    await quarantineWorkspace(
      client,
      input.tenantId,
      input.workspaceId,
      existing.id,
      input.userSubject,
    );
    return { status: "needs_reconciliation", operationId: existing.id };
  }
  if (existing && existing.status !== "pending") {
    throw new OperationClaimError(
      "operation_state_conflict",
      "The existing operation cannot be claimed from its current state.",
    );
  }

  if (input.approvalId) {
    const approvalResult = await client.query(
      `SELECT id
       FROM app.approvals
       WHERE tenant_id = $1::uuid
         AND workspace_id = $2::uuid
         AND id = $3::uuid
         AND action_hash = $4
         AND decision = 'approved'
         AND expires_at > now()
         AND requested_by_subject = $5
       FOR UPDATE`,
      [input.tenantId, input.workspaceId, input.approvalId, input.payloadHash, input.userSubject],
    );
    if (approvalResult.rows.length !== 1) {
      throw new OperationClaimError(
        "approval_not_valid",
        "A current approval for this exact operation is required.",
      );
    }
  }

  const operationId = existing?.id ?? randomUUID();
  const leaseResult = await client.query(
    `UPDATE app.workspaces
     SET active_operation_id = $3::uuid,
         lease_expires_at = now() + ($4::integer * interval '1 millisecond'),
         next_fencing_token = next_fencing_token + 1,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND id = $2::uuid
       AND status = 'active'
       AND active_operation_id IS NULL
     RETURNING
       (next_fencing_token - 1)::text AS "fencingToken",
       lease_expires_at::text AS "leaseExpiresAt"`,
    [input.tenantId, input.workspaceId, operationId, leaseDurationMs],
  );
  const lease = leaseResult.rows[0] as LeaseRow | undefined;
  if (!lease) {
    throw new OperationClaimError(
      "operation_state_conflict",
      "Workspace claim changed while the operation was being prepared.",
    );
  }

  if (existing) {
    const updateResult = await client.query(
      `UPDATE app.operations
       SET status = 'running',
           fencing_token = $3::bigint,
           attempt_count = attempt_count + 1,
           started_at = now(),
           completed_at = NULL,
           error_code = NULL,
           updated_at = now()
       WHERE tenant_id = $1::uuid
         AND id = $2::uuid
         AND status = 'pending'`,
      [input.tenantId, operationId, lease.fencingToken],
    );
    if (updateResult.rowCount !== 1) {
      throw new OperationClaimError(
        "operation_state_conflict",
        "The pending operation changed before it could be claimed.",
      );
    }
  } else {
    await client.query(
      `INSERT INTO app.operations (
         id, tenant_id, workspace_id, session_id, initiated_by_subject,
         operation_key, payload_hash, kind, status, approval_id,
         fencing_token, attempt_count, started_at
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
         $6, $7, $8, 'running', $9::uuid,
         $10::bigint, 1, now()
       )`,
      [
        operationId,
        input.tenantId,
        input.workspaceId,
        input.sessionId ?? null,
        input.userSubject,
        input.operationKey,
        input.payloadHash,
        input.kind,
        input.approvalId ?? null,
        lease.fencingToken,
      ],
    );
  }

  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, session_id, workspace_id, operation_id,
       event_type, details
     ) VALUES (
       $1::uuid, $2, $3::uuid, $4::uuid, $5::uuid,
       'operation.claimed',
       jsonb_build_object('kind', $6, 'payloadHash', $7, 'fencingToken', $8)
     )`,
    [
      input.tenantId,
      input.userSubject,
      input.sessionId ?? null,
      input.workspaceId,
      operationId,
      input.kind,
      input.payloadHash,
      lease.fencingToken,
    ],
  );

  return {
    status: "claimed",
    operationId,
    fencingToken: lease.fencingToken,
    leaseExpiresAt: lease.leaseExpiresAt,
  };
}


export interface OperationFenceInput {
  tenantId: string;
  workspaceId: string;
  operationId: string;
  userSubject: string;
  fencingToken: string;
}

export type OperationLifecycleResult =
  | { status: "renewed"; leaseExpiresAt: string }
  | { status: "completed"; operationId: string; terminalStatus: OperationTerminalStatus }
  | { status: "terminal"; operationId: string; terminalStatus: OperationTerminalStatus }
  | { status: "stale_fence" }
  | { status: "needs_reconciliation"; operationId: string }
  | { status: "workspace_quarantined" };

function validateFenceInput(input: OperationFenceInput): void {
  requireUuid(input.tenantId, "tenantId");
  requireUuid(input.workspaceId, "workspaceId");
  requireUuid(input.operationId, "operationId");
  if (input.userSubject.length < 1 || input.userSubject.length > 255) {
    throw new OperationClaimError("invalid_input", "userSubject is invalid.");
  }
  if (!/^[1-9][0-9]{0,18}$/.test(input.fencingToken)) {
    throw new OperationClaimError("invalid_input", "fencingToken is invalid.");
  }
  if (BigInt(input.fencingToken) > 9_223_372_036_854_775_807n) {
    throw new OperationClaimError("invalid_input", "fencingToken exceeds the database range.");
  }
}

async function requireOperationWriter(
  client: DatabaseTransactionClient,
  tenantId: string,
  userSubject: string,
): Promise<void> {
  const membership = await findActiveTenantMembership(client, tenantId, userSubject);
  if (!membership || membership.role === "viewer") {
    throw new OperationClaimError(
      "not_authorized",
      "An active workspace member with write access is required.",
    );
  }
}

interface LockedWorkspaceRow extends WorkspaceRow {}

interface LockedOperationRow {
  status: string;
  fencingToken: string | null;
  sessionId: string | null;
  initiatedBySubject: string;
}

async function lockOperationAndWorkspace(
  client: DatabaseTransactionClient,
  input: OperationFenceInput,
): Promise<{ workspace: LockedWorkspaceRow; operation: LockedOperationRow }> {
  const workspaceResult = await client.query(
    `SELECT
       status,
       active_operation_id AS "activeOperationId",
       (lease_expires_at > now()) AS "leaseValid"
     FROM app.workspaces
     WHERE tenant_id = $1::uuid
       AND id = $2::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId],
  );
  const workspace = workspaceResult.rows[0] as LockedWorkspaceRow | undefined;
  if (!workspace) {
    throw new OperationClaimError("workspace_not_found", "Workspace does not exist.");
  }

  const operationResult = await client.query(
    `SELECT
       status,
       fencing_token::text AS "fencingToken",
       session_id AS "sessionId",
       initiated_by_subject AS "initiatedBySubject"
     FROM app.operations
     WHERE tenant_id = $1::uuid
       AND workspace_id = $2::uuid
       AND id = $3::uuid
     FOR UPDATE`,
    [input.tenantId, input.workspaceId, input.operationId],
  );
  const operation = operationResult.rows[0] as LockedOperationRow | undefined;
  if (!operation) {
    throw new OperationClaimError("operation_state_conflict", "Operation does not exist.");
  }
  if (operation.initiatedBySubject !== input.userSubject) {
    throw new OperationClaimError(
      "not_authorized",
      "Only the operation's initiating user can renew or finalize it.",
    );
  }

  return { workspace, operation };
}

/**
 * Extends a live lease without changing its fencing token. Expired leases are
 * quarantined, never revived. Call inside the corresponding authenticated transaction.
 */
export async function renewOperationLease(
  client: DatabaseTransactionClient,
  input: OperationFenceInput & { leaseDurationMs?: number },
): Promise<OperationLifecycleResult> {
  validateFenceInput(input);
  const leaseDurationMs = input.leaseDurationMs ?? 60_000;
  if (
    !Number.isInteger(leaseDurationMs) ||
    leaseDurationMs < MIN_LEASE_MS ||
    leaseDurationMs > MAX_LEASE_MS
  ) {
    throw new OperationClaimError(
      "invalid_input",
      `leaseDurationMs must be between ${MIN_LEASE_MS} and ${MAX_LEASE_MS}.`,
    );
  }

  await requireOperationWriter(client, input.tenantId, input.userSubject);
  const { workspace, operation } = await lockOperationAndWorkspace(client, input);

  if (workspace.status !== "active") return { status: "workspace_quarantined" };
  if (operation.fencingToken !== input.fencingToken) return { status: "stale_fence" };
  if (operation.status === "needs_reconciliation") {
    return { status: "needs_reconciliation", operationId: input.operationId };
  }
  if (operation.status !== "running") {
    throw new OperationClaimError(
      "operation_state_conflict",
      "Only a running operation can renew its lease.",
    );
  }
  if (workspace.activeOperationId !== input.operationId) {
    return { status: "stale_fence" };
  }
  if (!workspace.leaseValid) {
    await quarantineWorkspace(
      client,
      input.tenantId,
      input.workspaceId,
      input.operationId,
      input.userSubject,
    );
    return { status: "needs_reconciliation", operationId: input.operationId };
  }

  const result = await client.query(
    `UPDATE app.workspaces
     SET lease_expires_at = now() + ($4::integer * interval '1 millisecond'),
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND id = $2::uuid
       AND active_operation_id = $3::uuid
     RETURNING lease_expires_at::text AS "leaseExpiresAt"`,
    [input.tenantId, input.workspaceId, input.operationId, leaseDurationMs],
  );
  const row = result.rows[0] as { leaseExpiresAt: string } | undefined;
  if (!row) return { status: "stale_fence" };
  return { status: "renewed", leaseExpiresAt: row.leaseExpiresAt };
}

export interface CompleteOperationInput extends OperationFenceInput {
  outcome: OperationTerminalStatus;
  resultRef?: Record<string, unknown> | null;
  errorCode?: string | null;
}

/**
 * Finalizes a claimed operation only while its lease and fencing token are
 * current. The operation, workspace release, quota finalization, and audit
 * event commit atomically. Call inside the corresponding authenticated transaction.
 */
export async function completeOperation(
  client: DatabaseTransactionClient,
  input: CompleteOperationInput,
): Promise<OperationLifecycleResult> {
  validateFenceInput(input);
  await requireOperationWriter(client, input.tenantId, input.userSubject);

  let resultJson: string | null = null;
  if (input.resultRef !== undefined && input.resultRef !== null) {
    try {
      const serialized = JSON.stringify(input.resultRef);
      if (serialized === undefined) {
        throw new Error("resultRef did not serialize to JSON.");
      }
      resultJson = serialized;
    } catch {
      throw new OperationClaimError("invalid_input", "resultRef must be valid JSON.");
    }
    if (new TextEncoder().encode(resultJson).byteLength > 16_384) {
      throw new OperationClaimError("invalid_input", "resultRef exceeds the 16KB limit.");
    }
  }

  const errorCode = input.errorCode ?? null;
  if (errorCode !== null && !/^[a-z0-9_.-]{1,100}$/.test(errorCode)) {
    throw new OperationClaimError("invalid_input", "errorCode is invalid.");
  }
  if (input.outcome === "succeeded" && errorCode !== null) {
    throw new OperationClaimError(
      "invalid_input",
      "Successful operations cannot include an errorCode.",
    );
  }

  const { workspace, operation } = await lockOperationAndWorkspace(client, input);
  if (operation.fencingToken !== input.fencingToken) return { status: "stale_fence" };

  if (["succeeded", "failed", "cancelled"].includes(operation.status)) {
    if (operation.status !== input.outcome) {
      throw new OperationClaimError(
        "operation_state_conflict",
        "The operation was already finalized with a different outcome.",
      );
    }
    return {
      status: "terminal",
      operationId: input.operationId,
      terminalStatus: operation.status as OperationTerminalStatus,
    };
  }
  if (operation.status === "needs_reconciliation") {
    return { status: "needs_reconciliation", operationId: input.operationId };
  }
  if (operation.status !== "running") {
    throw new OperationClaimError(
      "operation_state_conflict",
      "Only a running operation can be completed.",
    );
  }
  if (workspace.status !== "active") return { status: "workspace_quarantined" };
  if (workspace.activeOperationId !== input.operationId) return { status: "stale_fence" };
  if (!workspace.leaseValid) {
    await quarantineWorkspace(
      client,
      input.tenantId,
      input.workspaceId,
      input.operationId,
      input.userSubject,
    );
    return { status: "needs_reconciliation", operationId: input.operationId };
  }

  const updated = await client.query(
    `UPDATE app.operations
     SET status = $4,
         completed_at = now(),
         result_ref = $5::jsonb,
         error_code = $6,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND id = $2::uuid
       AND fencing_token = $3::bigint
       AND status = 'running'
     RETURNING id`,
    [
      input.tenantId,
      input.operationId,
      input.fencingToken,
      input.outcome,
      resultJson,
      errorCode,
    ],
  );
  if (updated.rowCount !== 1) return { status: "stale_fence" };

  const released = await client.query(
    `UPDATE app.workspaces
     SET active_operation_id = NULL,
         lease_expires_at = NULL,
         revision = revision + CASE WHEN EXISTS (
           SELECT 1
           FROM app.operations AS completed_operation
           WHERE completed_operation.tenant_id = $1::uuid
             AND completed_operation.id = $3::uuid
             AND completed_operation.kind IN (
               'write_workspace_file',
               'stage_repository_file',
               'workspace_restore'
             )
         ) THEN 1 ELSE 0 END,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND id = $2::uuid
       AND active_operation_id = $3::uuid`,
    [input.tenantId, input.workspaceId, input.operationId],
  );
  if (released.rowCount !== 1) {
    throw new OperationClaimError(
      "operation_state_conflict",
      "Workspace lease could not be released atomically.",
    );
  }

  await client.query(
    `UPDATE app.quota_reservations
     SET status = $3,
         finalized_at = now()
     WHERE tenant_id = $1::uuid
       AND operation_id = $2::uuid
       AND status = 'reserved'`,
    [
      input.tenantId,
      input.operationId,
      input.outcome === "succeeded" ? "consumed" : "released",
    ],
  );

  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, session_id, workspace_id, operation_id,
       event_type, details
     ) VALUES (
       $1::uuid, $2, $3::uuid, $4::uuid, $5::uuid,
       'operation.completed',
       jsonb_build_object('outcome', $6, 'fencingToken', $7, 'errorCode', $8)
     )`,
    [
      input.tenantId,
      input.userSubject,
      operation.sessionId,
      input.workspaceId,
      input.operationId,
      input.outcome,
      input.fencingToken,
      errorCode,
    ],
  );

  return {
    status: "completed",
    operationId: input.operationId,
    terminalStatus: input.outcome,
  };
}
