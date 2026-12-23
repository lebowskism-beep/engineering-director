import { isValidTenantId } from "./tenant-memberships.js";
import type { DatabaseTransactionClient } from "./transaction.js";

export type SpritesExecState =
  | "starting"
  | "running"
  | "exited"
  | "cancelled"
  | "lost"
  | "failed";

export interface SpritesExecScope {
  tenantId: string;
  eveSessionId: string;
  providerProcessId: string;
}

export interface SpritesExecIdentity extends SpritesExecScope {
  id: string;
  spriteId: string;
  spriteName: string;
  externalGroupId: string;
  eveCallId?: string | null;
  payloadHash?: string | null;
}

export interface SpritesExecRecord extends SpritesExecIdentity {
  eveCallId: string | null;
  payloadHash: string | null;
  execSessionId: string | null;
  state: SpritesExecState;
  outputOffset: number;
  version: number;
  attachOwner: string | null;
  attachLeaseExpiresAt: string | null;
  exitCode: number | null;
  errorCode: string | null;
}

export interface SpritesExecTerminationLease {
  id: string;
  tenantId: string;
  processId: string;
  spriteName: string;
  execSessionId: string;
  attempts: number;
  leaseOwner: string;
  leaseToken: string;
}

export type SpritesExecMutation =
  | { status: "updated"; record: SpritesExecRecord }
  | { status: "conflict" }
  | { status: "not_found" };

export const MAX_SPRITES_EXEC_OUTPUT_BYTES = 16 * 1024 * 1024;
export const MAX_SPRITES_EXEC_OUTPUT_BYTES_PER_TENANT = 256 * 1024 * 1024;

export class SpritesExecRegistryError extends Error {
  constructor(
    readonly code: "invalid_input" | "identity_conflict" | "storage_invariant" | "output_limit_exceeded" | "tenant_quota_exceeded",
    message: string,
  ) {
    super(message);
    this.name = "SpritesExecRegistryError";
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SPRITE_NAME_PATTERN = /^ed-[0-9a-f]{40}$/;
const ERROR_CODE_PATTERN = /^[a-z0-9_.-]{1,100}$/;
const ACTIVE_STATES: SpritesExecState[] = ["starting", "running"];
const TERMINAL_STATES: SpritesExecState[] = ["exited", "cancelled", "lost", "failed"];

function validText(value: string, max: number): boolean {
  return typeof value === "string" &&
    value.length >= 1 &&
    value.length <= max &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/.test(value);
}

function validateScope(scope: SpritesExecScope): void {
  if (
    !isValidTenantId(scope.tenantId) ||
    !validText(scope.eveSessionId, 255) ||
    !UUID_PATTERN.test(scope.providerProcessId)
  ) {
    throw new SpritesExecRegistryError("invalid_input", "Sprites exec scope is invalid.");
  }
}

function validateIdentity(identity: SpritesExecIdentity): void {
  validateScope(identity);
  if (
    !UUID_PATTERN.test(identity.id) ||
    !validText(identity.spriteId, 255) ||
    !SPRITE_NAME_PATTERN.test(identity.spriteName) ||
    !validText(identity.externalGroupId, 128) ||
    ((identity.eveCallId ?? null) === null) !== ((identity.payloadHash ?? null) === null) ||
    (identity.eveCallId != null && !validText(identity.eveCallId, 255)) ||
    (identity.payloadHash != null && !/^[0-9a-f]{64}$/.test(identity.payloadHash))
  ) {
    throw new SpritesExecRegistryError("invalid_input", "Sprites exec identity is invalid.");
  }
}

function parseCounter(value: unknown, name: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new SpritesExecRegistryError("storage_invariant", `Stored ${name} is invalid.`);
  }
  return parsed;
}

function mapRecord(row: Record<string, unknown>): SpritesExecRecord {
  const state = row.state;
  if (
    typeof row.id !== "string" ||
    typeof row.tenantId !== "string" ||
    typeof row.eveSessionId !== "string" ||
    typeof row.providerProcessId !== "string" ||
    typeof row.spriteId !== "string" ||
    typeof row.spriteName !== "string" ||
    typeof row.externalGroupId !== "string" ||
    !(row.eveCallId === null || typeof row.eveCallId === "string") ||
    !(row.payloadHash === null || typeof row.payloadHash === "string") ||
    ((row.eveCallId === null) !== (row.payloadHash === null)) ||
    (row.eveCallId !== null && !validText(row.eveCallId, 255)) ||
    (row.payloadHash !== null && !/^[0-9a-f]{64}$/.test(row.payloadHash)) ||
    !(row.execSessionId === null || typeof row.execSessionId === "string") ||
    ![...ACTIVE_STATES, ...TERMINAL_STATES].includes(state as SpritesExecState) ||
    !(row.attachOwner === null || typeof row.attachOwner === "string") ||
    !(row.attachLeaseExpiresAt === null || typeof row.attachLeaseExpiresAt === "string") ||
    !(row.exitCode === null || Number.isInteger(Number(row.exitCode))) ||
    !(row.errorCode === null || typeof row.errorCode === "string") ||
    !isValidTenantId(row.tenantId) ||
    !UUID_PATTERN.test(row.id) ||
    !UUID_PATTERN.test(row.providerProcessId) ||
    !SPRITE_NAME_PATTERN.test(row.spriteName) ||
    !validText(row.eveSessionId, 255) ||
    !validText(row.spriteId, 255) ||
    !validText(row.externalGroupId, 128)
  ) {
    throw new SpritesExecRegistryError("storage_invariant", "Sprites exec database record is invalid.");
  }

  const outputOffset = parseCounter(row.outputOffset, "output offset");
  const version = parseCounter(row.version, "version");
  const exitCode = row.exitCode === null ? null : Number(row.exitCode);
  if (
    (state === "running" && row.execSessionId === null) ||
    (state === "exited" && (row.execSessionId === null || exitCode === null || exitCode < 0 || exitCode > 255)) ||
    (state !== "exited" && exitCode !== null) ||
    ((row.attachOwner === null) !== (row.attachLeaseExpiresAt === null))
  ) {
    throw new SpritesExecRegistryError("storage_invariant", "Sprites exec lifecycle data is inconsistent.");
  }

  return {
    id: row.id,
    tenantId: row.tenantId,
    eveSessionId: row.eveSessionId,
    providerProcessId: row.providerProcessId,
    spriteId: row.spriteId,
    spriteName: row.spriteName,
    externalGroupId: row.externalGroupId,
    eveCallId: row.eveCallId,
    payloadHash: row.payloadHash,
    execSessionId: row.execSessionId,
    state: state as SpritesExecState,
    outputOffset,
    version,
    attachOwner: row.attachOwner,
    attachLeaseExpiresAt: row.attachLeaseExpiresAt,
    exitCode,
    errorCode: row.errorCode,
  };
}

const RETURNING_COLUMNS = `
  id,
  tenant_id AS "tenantId",
  eve_session_id AS "eveSessionId",
  provider_process_id AS "providerProcessId",
  sprite_id AS "spriteId",
  sprite_name AS "spriteName",
  external_group_id AS "externalGroupId",
  eve_call_id AS "eveCallId",
  payload_hash AS "payloadHash",
  exec_session_id AS "execSessionId",
  lifecycle_state AS state,
  output_offset::text AS "outputOffset",
  version::text AS version,
  attach_owner AS "attachOwner",
  attach_lease_expires_at::text AS "attachLeaseExpiresAt",
  exit_code AS "exitCode",
  error_code AS "errorCode"
`;

function mapUpdated(result: { rows: unknown[]; rowCount: number | null }): SpritesExecMutation {
  if (result.rowCount !== 1 || !result.rows[0]) return { status: "conflict" };
  return {
    status: "updated",
    record: mapRecord(result.rows[0] as Record<string, unknown>),
  };
}

/** Create the idempotency record before asking the provider to spawn a command. */
export async function createStartingSpritesExec(
  client: DatabaseTransactionClient,
  identity: SpritesExecIdentity,
): Promise<{ record: SpritesExecRecord; created: boolean }> {
  validateIdentity(identity);
  const inserted = await client.query(
    `INSERT INTO app.sprites_exec_processes (
       id, tenant_id, eve_session_id, provider_process_id,
       sprite_id, sprite_name, external_group_id, eve_call_id, payload_hash, lifecycle_state
     ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, $9, 'starting')
     ON CONFLICT (tenant_id, eve_session_id, provider_process_id) DO NOTHING
     RETURNING ${RETURNING_COLUMNS}`,
    [
      identity.id, identity.tenantId, identity.eveSessionId,
      identity.providerProcessId, identity.spriteId, identity.spriteName,
      identity.externalGroupId,
      identity.eveCallId ?? null,
      identity.payloadHash ?? null,
    ],
  );
  if (inserted.rowCount === 1 && inserted.rows[0]) {
    return { record: mapRecord(inserted.rows[0] as Record<string, unknown>), created: true };
  }

  const existing = await client.query(
    `SELECT ${RETURNING_COLUMNS}
     FROM app.sprites_exec_processes
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
     FOR UPDATE`,
    [identity.tenantId, identity.eveSessionId, identity.providerProcessId],
  );
  const row = existing.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new SpritesExecRegistryError("storage_invariant", "Idempotent Sprites exec record could not be read back.");
  }
  const record = mapRecord(row);
  if (
    record.spriteId !== identity.spriteId ||
    record.spriteName !== identity.spriteName ||
    record.externalGroupId !== identity.externalGroupId ||
    record.eveCallId !== (identity.eveCallId ?? null) ||
    record.payloadHash !== (identity.payloadHash ?? null)
  ) {
    throw new SpritesExecRegistryError("identity_conflict", "The provider process ID is already bound to a different immutable Sprite or invocation identity.");
  }
  return { record, created: false };
}

/** Read only through the complete tenant, Eve-session, and provider-process scope. */
export async function findSpritesExec(
  client: DatabaseTransactionClient,
  scope: SpritesExecScope,
): Promise<SpritesExecRecord | null> {
  validateScope(scope);
  const result = await client.query(
    `SELECT ${RETURNING_COLUMNS}
     FROM app.sprites_exec_processes
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
     LIMIT 1`,
    [scope.tenantId, scope.eveSessionId, scope.providerProcessId],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  return row ? mapRecord(row) : null;
}

/** Persist the provider's session_info before exposing the process as running. */
export async function recordSpritesExecSession(
  client: DatabaseTransactionClient,
  input: SpritesExecScope & {
    execSessionId: string;
    expectedVersion: number;
  },
): Promise<SpritesExecMutation> {
  validateScope(input);
  if (
    !validText(input.execSessionId, 255) ||
    !Number.isSafeInteger(input.expectedVersion) ||
    input.expectedVersion < 0
  ) throw new SpritesExecRegistryError("invalid_input", "Remote exec session update is invalid.");

  const result = await client.query(
    `UPDATE app.sprites_exec_processes
     SET exec_session_id = $4,
         lifecycle_state = 'running',
         last_attached_at = now(),
         version = version + 1,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND lifecycle_state = 'starting'
       AND exec_session_id IS NULL
       AND version = $5::bigint
     RETURNING ${RETURNING_COLUMNS}`,
    [input.tenantId, input.eveSessionId, input.providerProcessId, input.execSessionId, input.expectedVersion],
  );
  if (result.rowCount === 1) return mapUpdated(result);
  const current = await findSpritesExec(client, input);
  if (current?.state === "running" && current.execSessionId === input.execSessionId) {
    return { status: "updated", record: current };
  }
  return { status: current ? "conflict" : "not_found" };
}

/** One worker wins the attachment lease. The version is the fencing token. */
export async function claimSpritesExecAttachment(
  client: DatabaseTransactionClient,
  input: SpritesExecScope & {
    owner: string;
    leaseDurationMs?: number;
    expectedVersion: number;
  },
): Promise<SpritesExecMutation> {
  validateScope(input);
  const leaseDurationMs = input.leaseDurationMs ?? 10_000;
  if (
    !validText(input.owner, 255) ||
    !Number.isSafeInteger(input.expectedVersion) ||
    input.expectedVersion < 0 ||
    !Number.isInteger(leaseDurationMs) ||
    leaseDurationMs < 1_000 ||
    leaseDurationMs > 30_000
  ) throw new SpritesExecRegistryError("invalid_input", "Sprites attachment claim is invalid.");

  const result = await client.query(
    `UPDATE app.sprites_exec_processes
     SET attach_owner = $4,
         attach_lease_expires_at = now() + ($5::integer * interval '1 millisecond'),
         last_attached_at = now(),
         version = version + 1,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND lifecycle_state = 'running'
       AND version = $6::bigint
       AND (attach_lease_expires_at IS NULL OR attach_lease_expires_at <= now())
     RETURNING ${RETURNING_COLUMNS}`,
    [input.tenantId, input.eveSessionId, input.providerProcessId, input.owner, leaseDurationMs, input.expectedVersion],
  );
  return mapUpdated(result);
}

/** Renew only a still-live lease owned by this worker. */
export async function renewSpritesExecAttachment(
  client: DatabaseTransactionClient,
  input: SpritesExecScope & { owner: string; expectedVersion: number; leaseDurationMs?: number },
): Promise<SpritesExecMutation> {
  validateScope(input);
  const leaseDurationMs = input.leaseDurationMs ?? 10_000;
  if (
    !validText(input.owner, 255) ||
    !Number.isSafeInteger(input.expectedVersion) ||
    input.expectedVersion < 0 ||
    !Number.isInteger(leaseDurationMs) ||
    leaseDurationMs < 1_000 ||
    leaseDurationMs > 30_000
  ) throw new SpritesExecRegistryError("invalid_input", "Sprites attachment renewal is invalid.");

  const result = await client.query(
    `UPDATE app.sprites_exec_processes
     SET attach_lease_expires_at = now() + ($5::integer * interval '1 millisecond'),
         version = version + 1,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND lifecycle_state = 'running'
       AND attach_owner = $4
       AND attach_lease_expires_at > now()
       AND version = $6::bigint
     RETURNING ${RETURNING_COLUMNS}`,
    [input.tenantId, input.eveSessionId, input.providerProcessId, input.owner, leaseDurationMs, input.expectedVersion],
  );
  return mapUpdated(result);
}

/** Release is fenced and cannot clear another worker's lease. */
export async function releaseSpritesExecAttachment(
  client: DatabaseTransactionClient,
  input: SpritesExecScope & { owner: string; expectedVersion: number },
): Promise<SpritesExecMutation> {
  validateScope(input);
  if (!validText(input.owner, 255) || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw new SpritesExecRegistryError("invalid_input", "Sprites attachment release is invalid.");
  }
  const result = await client.query(
    `UPDATE app.sprites_exec_processes
     SET attach_owner = NULL,
         attach_lease_expires_at = NULL,
         version = version + 1,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND lifecycle_state = 'running'
       AND attach_owner = $4
       AND attach_lease_expires_at > now()
       AND version = $5::bigint
     RETURNING ${RETURNING_COLUMNS}`,
    [input.tenantId, input.eveSessionId, input.providerProcessId, input.owner, input.expectedVersion],
  );
  return mapUpdated(result);
}

/** Advance only from the exact committed offset while the caller still owns the lease. */
export async function advanceSpritesExecOutputOffset(
  client: DatabaseTransactionClient,
  input: SpritesExecScope & {
    owner: string;
    expectedVersion: number;
    expectedOffset: number;
    nextOffset: number;
  },
): Promise<SpritesExecMutation> {
  validateScope(input);
  if (
    !validText(input.owner, 255) ||
    !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 ||
    !Number.isSafeInteger(input.expectedOffset) || input.expectedOffset < 0 ||
    !Number.isSafeInteger(input.nextOffset) || input.nextOffset <= input.expectedOffset
  ) throw new SpritesExecRegistryError("invalid_input", "Sprites output offset update is invalid.");

  const result = await client.query(
    `UPDATE app.sprites_exec_processes
     SET output_offset = $6::bigint,
         last_output_at = now(),
         version = version + 1,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND lifecycle_state = 'running'
       AND attach_owner = $4
       AND attach_lease_expires_at > now()
       AND version = $5::bigint
       AND output_offset = $7::bigint
       AND $6::bigint > output_offset
     RETURNING ${RETURNING_COLUMNS}`,
    [input.tenantId, input.eveSessionId, input.providerProcessId, input.owner, input.expectedVersion, input.nextOffset, input.expectedOffset],
  );
  return mapUpdated(result);
}

/** Terminal transitions require the current attachment lease and fencing version. */
/**
 * Persist a remote termination intent. Callers must run this in the same
 * transaction as the local lifecycle transition when one is being committed.
 */
export async function enqueueSpritesExecTermination(
  client: DatabaseTransactionClient,
  scope: SpritesExecScope,
): Promise<boolean> {
  validateScope(scope);
  const result = await client.query(
    `INSERT INTO app.sprites_exec_termination_outbox (
       tenant_id, process_id, eve_session_id, provider_process_id,
       sprite_name, exec_session_id
     )
     SELECT tenant_id, id, eve_session_id, provider_process_id,
            sprite_name, exec_session_id
     FROM app.sprites_exec_processes
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND exec_session_id IS NOT NULL
     ON CONFLICT (tenant_id, process_id) DO NOTHING
     RETURNING id`,
    [scope.tenantId, scope.eveSessionId, scope.providerProcessId],
  );
  return result.rowCount === 1;
}

export async function claimSpritesExecTermination(
  client: DatabaseTransactionClient,
  input: {
    owner: string;
    leaseDurationMs: number;
    scope?: SpritesExecScope;
  },
): Promise<SpritesExecTerminationLease | null> {
  if (
    !validText(input.owner, 255) ||
    !Number.isSafeInteger(input.leaseDurationMs) ||
    input.leaseDurationMs < 1_000 ||
    input.leaseDurationMs > 60_000
  ) {
    throw new SpritesExecRegistryError("invalid_input", "Sprites termination lease is invalid.");
  }
  if (input.scope) validateScope(input.scope);
  const result = await client.query(
    `WITH candidate AS (
       SELECT id
       FROM app.sprites_exec_termination_outbox
       WHERE (
         (status = 'pending' AND next_attempt_at <= now())
         OR (status = 'leased' AND lease_expires_at <= now())
       )
       AND ($2::uuid IS NULL OR tenant_id = $2::uuid)
       AND ($3::text IS NULL OR eve_session_id = $3)
       AND ($4::uuid IS NULL OR provider_process_id = $4::uuid)
       ORDER BY next_attempt_at, created_at
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE app.sprites_exec_termination_outbox AS outbox
     SET status = 'leased',
         lease_owner = $1,
         lease_token = gen_random_uuid(),
         lease_expires_at = now() + ($5::bigint * interval '1 millisecond'),
         attempts = attempts + 1,
         updated_at = now()
     FROM candidate
     WHERE outbox.id = candidate.id
     RETURNING outbox.id::text AS id,
       outbox.tenant_id::text AS "tenantId",
       outbox.process_id::text AS "processId",
       outbox.sprite_name AS "spriteName",
       outbox.exec_session_id AS "execSessionId",
       outbox.attempts,
       outbox.lease_owner AS "leaseOwner",
       outbox.lease_token::text AS "leaseToken"`,
    [
      input.owner,
      input.scope?.tenantId ?? null,
      input.scope?.eveSessionId ?? null,
      input.scope?.providerProcessId ?? null,
      input.leaseDurationMs,
    ],
  );
  if (result.rowCount !== 1 || !result.rows[0]) return null;
  const row = result.rows[0] as Record<string, unknown>;
  const attempts = Number(row.attempts);
  if (
    typeof row.id !== "string" ||
    !UUID_PATTERN.test(row.id) ||
    typeof row.tenantId !== "string" ||
    !isValidTenantId(row.tenantId) ||
    typeof row.processId !== "string" ||
    !UUID_PATTERN.test(row.processId) ||
    typeof row.spriteName !== "string" ||
    !SPRITE_NAME_PATTERN.test(row.spriteName) ||
    typeof row.execSessionId !== "string" ||
    !validText(row.execSessionId, 255) ||
    !Number.isSafeInteger(attempts) ||
    attempts < 1 ||
    row.leaseOwner !== input.owner ||
    typeof row.leaseToken !== "string" ||
    !UUID_PATTERN.test(row.leaseToken)
  ) {
    throw new SpritesExecRegistryError("storage_invariant", "Sprites termination lease is invalid.");
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    processId: row.processId,
    spriteName: row.spriteName,
    execSessionId: row.execSessionId,
    attempts,
    leaseOwner: input.owner,
    leaseToken: row.leaseToken,
  };
}

export async function resolveSpritesExecTermination(
  client: DatabaseTransactionClient,
  input: Pick<SpritesExecTerminationLease, "id" | "leaseOwner" | "leaseToken">,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE app.sprites_exec_termination_outbox
     SET status = 'resolved',
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error = NULL,
         resolved_at = now(),
         updated_at = now()
     WHERE id = $1::uuid
       AND status = 'leased'
       AND lease_owner = $2
       AND lease_token = $3::uuid
       AND lease_expires_at > now()`,
    [input.id, input.leaseOwner, input.leaseToken],
  );
  return result.rowCount === 1;
}

export async function retrySpritesExecTermination(
  client: DatabaseTransactionClient,
  input: Pick<SpritesExecTerminationLease, "id" | "leaseOwner" | "leaseToken"> & {
    delayMs: number;
    error: string;
  },
): Promise<boolean> {
  if (
    !Number.isSafeInteger(input.delayMs) ||
    input.delayMs < 1_000 ||
    input.delayMs > 300_000 ||
    typeof input.error !== "string"
  ) {
    throw new SpritesExecRegistryError("invalid_input", "Sprites termination retry is invalid.");
  }
  const result = await client.query(
    `UPDATE app.sprites_exec_termination_outbox
     SET status = 'pending',
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         next_attempt_at = now() + ($4::bigint * interval '1 millisecond'),
         last_error = $5,
         updated_at = now()
     WHERE id = $1::uuid
       AND status = 'leased'
       AND lease_owner = $2
       AND lease_token = $3::uuid
       AND lease_expires_at > now()`,
    [input.id, input.leaseOwner, input.leaseToken, input.delayMs, input.error.slice(0, 1000)],
  );
  return result.rowCount === 1;
}

export async function finishSpritesExec(
  client: DatabaseTransactionClient,
  input: SpritesExecScope & {
    owner: string;
    expectedVersion: number;
    outcome: "exited" | "cancelled" | "lost" | "failed";
    exitCode?: number | null;
    errorCode?: string | null;
  },
): Promise<SpritesExecMutation> {
  validateScope(input);
  const exitCode = input.exitCode ?? null;
  const errorCode = input.errorCode ?? null;
  if (
    !validText(input.owner, 255) ||
    !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 ||
    !TERMINAL_STATES.includes(input.outcome) ||
    (input.outcome === "exited" && (!Number.isInteger(exitCode) || exitCode! < 0 || exitCode! > 255)) ||
    (input.outcome !== "exited" && exitCode !== null) ||
    (errorCode !== null && !ERROR_CODE_PATTERN.test(errorCode))
  ) throw new SpritesExecRegistryError("invalid_input", "Sprites terminal transition is invalid.");

  const result = await client.query(
    `UPDATE app.sprites_exec_processes
     SET lifecycle_state = $6,
         exit_code = $7,
         error_code = $8,
         completed_at = now(),
         attach_owner = NULL,
         attach_lease_expires_at = NULL,
         version = version + 1,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND lifecycle_state = 'running'
       AND attach_owner = $4
       AND attach_lease_expires_at > now()
       AND version = $5::bigint
     RETURNING ${RETURNING_COLUMNS}`,
    [input.tenantId, input.eveSessionId, input.providerProcessId, input.owner, input.expectedVersion, input.outcome, exitCode, errorCode],
  );
  if (result.rowCount === 1) {
    const mutation = mapUpdated(result);
    if (mutation.status === "updated" && input.outcome !== "exited") {
      await enqueueSpritesExecTermination(client, input);
    }
    return mutation;
  }
  const current = await findSpritesExec(client, input);
  if (!current) return { status: "not_found" };
  if (
    current.state === input.outcome &&
    current.exitCode === exitCode &&
    current.errorCode === errorCode
  ) {
    if (input.outcome !== "exited") {
      await enqueueSpritesExecTermination(client, input);
    }
    return { status: "updated", record: current };
  }
  return { status: "conflict" };
}

/** Resolve a spawn that failed or was cancelled before session_info arrived. */
export async function finishStartingSpritesExec(
  client: DatabaseTransactionClient,
  input: SpritesExecScope & {
    expectedVersion: number;
    outcome: "cancelled" | "lost" | "failed";
    errorCode?: string | null;
  },
): Promise<SpritesExecMutation> {
  validateScope(input);
  const errorCode = input.errorCode ?? null;
  if (
    !Number.isSafeInteger(input.expectedVersion) ||
    input.expectedVersion < 0 ||
    !["cancelled", "lost", "failed"].includes(input.outcome) ||
    (errorCode !== null && !ERROR_CODE_PATTERN.test(errorCode))
  ) {
    throw new SpritesExecRegistryError("invalid_input", "Starting-process terminal transition is invalid.");
  }
  const result = await client.query(
    `UPDATE app.sprites_exec_processes
     SET lifecycle_state = $4,
         error_code = $5,
         completed_at = now(),
         version = version + 1,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND lifecycle_state = 'starting'
       AND version = $6::bigint
     RETURNING ${RETURNING_COLUMNS}`,
    [
      input.tenantId,
      input.eveSessionId,
      input.providerProcessId,
      input.outcome,
      errorCode,
      input.expectedVersion,
    ],
  );
  if (result.rowCount === 1) return mapUpdated(result);
  const current = await findSpritesExec(client, input);
  if (!current) return { status: "not_found" };
  if (current.state === input.outcome && current.errorCode === errorCode) {
    return { status: "updated", record: current };
  }
  return { status: "conflict" };
}


/**
 * Fence all nonterminal processes after their owning Sprite is stopped or deleted.
 * This intentionally invalidates every attachment lease for the exact tenant,
 * Eve session, and immutable Sprite identity.
 */
export async function finishActiveSpritesExecsForSession(
  client: DatabaseTransactionClient,
  input: {
    tenantId: string;
    eveSessionId: string;
    spriteId: string;
    spriteName: string;
    externalGroupId: string;
    outcome: "cancelled" | "lost";
    errorCode: string;
  },
): Promise<number> {
  if (
    !isValidTenantId(input.tenantId) ||
    !validText(input.eveSessionId, 255) ||
    !validText(input.spriteId, 255) ||
    !SPRITE_NAME_PATTERN.test(input.spriteName) ||
    !validText(input.externalGroupId, 128) ||
    !["cancelled", "lost"].includes(input.outcome) ||
    !ERROR_CODE_PATTERN.test(input.errorCode)
  ) {
    throw new SpritesExecRegistryError("invalid_input", "Sprites session cleanup scope is invalid.");
  }
  const result = await client.query(
    `WITH fenced AS (
       UPDATE app.sprites_exec_processes
       SET lifecycle_state = $6,
           error_code = $7,
           completed_at = now(),
           attach_owner = NULL,
           attach_lease_expires_at = NULL,
           version = version + 1,
           updated_at = now()
       WHERE tenant_id = $1::uuid
         AND eve_session_id = $2
         AND sprite_id = $3
         AND sprite_name = $4
         AND external_group_id = $5
         AND lifecycle_state IN ('starting', 'running')
       RETURNING tenant_id, id AS process_id, eve_session_id,
         provider_process_id, sprite_name, exec_session_id
     ), queued AS (
       INSERT INTO app.sprites_exec_termination_outbox (
         tenant_id, process_id, eve_session_id, provider_process_id,
         sprite_name, exec_session_id
       )
       SELECT tenant_id, process_id, eve_session_id, provider_process_id,
         sprite_name, exec_session_id
       FROM fenced
       WHERE exec_session_id IS NOT NULL
       ON CONFLICT (tenant_id, process_id) DO NOTHING
       RETURNING id
     )
     SELECT count(*)::text AS "finishedCount"
     FROM fenced
     CROSS JOIN (SELECT count(*) FROM queued) AS queued_count`,
    [
      input.tenantId,
      input.eveSessionId,
      input.spriteId,
      input.spriteName,
      input.externalGroupId,
      input.outcome,
      input.errorCode,
    ],
  );
  const finishedCount = Number((result.rows[0] as Record<string, unknown> | undefined)?.finishedCount);
  if (!Number.isSafeInteger(finishedCount) || finishedCount < 0) {
    throw new SpritesExecRegistryError("storage_invariant", "Sprites session cleanup count is invalid.");
  }
  return finishedCount;
}


export interface SpritesExecOutputChunk extends SpritesExecScope {
  sequence: number;
  startOffset: number;
  endOffset: number;
  channel: "stdout" | "stderr";
  bytes: Uint8Array;
}

function mapOutputChunk(row: Record<string, unknown>, scope: SpritesExecScope): SpritesExecOutputChunk {
  if (
    typeof row.sequence !== "string" && typeof row.sequence !== "number" ||
    typeof row.startOffset !== "string" && typeof row.startOffset !== "number" ||
    typeof row.endOffset !== "string" && typeof row.endOffset !== "number" ||
    (row.channel !== "stdout" && row.channel !== "stderr") ||
    !(row.bytes instanceof Uint8Array)
  ) {
    throw new SpritesExecRegistryError("storage_invariant", "Stored Sprites output chunk is invalid.");
  }
  const sequence = parseCounter(row.sequence, "output sequence");
  const startOffset = parseCounter(row.startOffset, "output start offset");
  const endOffset = parseCounter(row.endOffset, "output end offset");
  if (
    endOffset <= startOffset ||
    endOffset - startOffset !== row.bytes.byteLength ||
    sequence !== startOffset
  ) {
    throw new SpritesExecRegistryError("storage_invariant", "Stored Sprites output chunk offsets are inconsistent.");
  }
  return {
    ...scope,
    sequence,
    startOffset,
    endOffset,
    channel: row.channel,
    bytes: new Uint8Array(row.bytes),
  };
}

/**
 * Persist one output chunk and advance the process offset under the same caller
 * transaction. If the insert fails, the caller's transaction must roll back
 * the offset update as well. Sequence is the chunk's starting byte offset.
 */
export async function appendSpritesExecOutputChunk(
  client: DatabaseTransactionClient,
  input: SpritesExecScope & {
    owner: string;
    expectedVersion: number;
    expectedOffset: number;
    channel: "stdout" | "stderr";
    bytes: Uint8Array;
  },
): Promise<SpritesExecMutation> {
  validateScope(input);
  if (
    !validText(input.owner, 255) ||
    !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 ||
    !Number.isSafeInteger(input.expectedOffset) || input.expectedOffset < 0 ||
    !(input.bytes instanceof Uint8Array) ||
    input.bytes.byteLength < 1 ||
    input.bytes.byteLength > 64 * 1024 ||
    (input.channel !== "stdout" && input.channel !== "stderr")
  ) {
    throw new SpritesExecRegistryError("invalid_input", "Sprites output chunk is invalid.");
  }
  const nextOffset = input.expectedOffset + input.bytes.byteLength;
  if (!Number.isSafeInteger(nextOffset)) {
    throw new SpritesExecRegistryError("invalid_input", "Sprites output offset exceeds safe integer bounds.");
  }
  if (nextOffset > MAX_SPRITES_EXEC_OUTPUT_BYTES) {
    throw new SpritesExecRegistryError(
      "output_limit_exceeded",
      `Sprites process output exceeded the ${MAX_SPRITES_EXEC_OUTPUT_BYTES}-byte per-process limit.`,
    );
  }

  const advanced = await client.query(
    `UPDATE app.sprites_exec_processes
     SET output_offset = $6::bigint,
         last_output_at = now(),
         version = version + 1,
         updated_at = now()
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND lifecycle_state = 'running'
       AND attach_owner = $4
       AND attach_lease_expires_at > now()
       AND version = $5::bigint
       AND output_offset = $7::bigint
     RETURNING ${RETURNING_COLUMNS}`,
    [
      input.tenantId, input.eveSessionId, input.providerProcessId,
      input.owner, input.expectedVersion, nextOffset, input.expectedOffset,
    ],
  );
  if (advanced.rowCount !== 1 || !advanced.rows[0]) return { status: "conflict" };

  try {
    await client.query(
    `INSERT INTO app.sprites_exec_output_chunks (
       tenant_id, eve_session_id, provider_process_id,
       chunk_sequence, start_offset, end_offset, channel, chunk_bytes
     ) VALUES ($1::uuid, $2, $3::uuid, $4::bigint, $5::bigint, $6::bigint, $7, $8::bytea)`,
    [
      input.tenantId, input.eveSessionId, input.providerProcessId,
      input.expectedOffset, input.expectedOffset, nextOffset, input.channel, input.bytes,
    ],
    );
  } catch (error) {
    const databaseError = error as { code?: unknown; constraint?: unknown };
    if (databaseError.code === "23514" && databaseError.constraint === "sprites_exec_output_tenant_quota") {
      throw new SpritesExecRegistryError(
        "tenant_quota_exceeded",
        `Tenant Sprites output exceeded the ${MAX_SPRITES_EXEC_OUTPUT_BYTES_PER_TENANT}-byte quota.`,
      );
    }
    throw error;
  }
  return mapUpdated(advanced);
}

/** Read a bounded, ordered page of binary output for process recovery/replay. */
export async function listSpritesExecOutputChunks(
  client: DatabaseTransactionClient,
  input: SpritesExecScope & { fromOffset?: number; limit?: number },
): Promise<SpritesExecOutputChunk[]> {
  validateScope(input);
  const fromOffset = input.fromOffset ?? 0;
  const limit = input.limit ?? 256;
  if (
    !Number.isSafeInteger(fromOffset) || fromOffset < 0 ||
    !Number.isInteger(limit) || limit < 1 || limit > 512
  ) {
    throw new SpritesExecRegistryError("invalid_input", "Sprites output replay range is invalid.");
  }
  const result = await client.query(
    `SELECT chunk_sequence::text AS sequence,
            start_offset::text AS "startOffset",
            end_offset::text AS "endOffset",
            channel,
            chunk_bytes AS bytes
     FROM app.sprites_exec_output_chunks
     WHERE tenant_id = $1::uuid
       AND eve_session_id = $2
       AND provider_process_id = $3::uuid
       AND start_offset >= $4::bigint
       AND expires_at > now()
     ORDER BY start_offset ASC
     LIMIT $5::integer`,
    [input.tenantId, input.eveSessionId, input.providerProcessId, fromOffset, limit],
  );
  return result.rows.map((row) => mapOutputChunk(row as Record<string, unknown>, input));
}
