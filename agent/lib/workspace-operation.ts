import { createHash } from "node:crypto";
import type { SessionContext } from "eve/context";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { requireExternalAgentGrantIfNeeded } from "../../src/auth/external-agent-grants.js";
import { findRegisteredAgentSession } from "../../src/db/agent-sessions.js";
import {
  getWorkspaceDatabaseRevision,
  getWorkspaceDatabaseRevisionState,
} from "../../src/db/workspaces.js";
import {
  claimOperation,
  completeOperation,
  renewOperationLease,
  type OperationFenceInput,
} from "../../src/db/operations.js";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import { parseRepositoryTarget } from "../../src/security/repository-target.js";
import { requireBuildAuthorization } from "./workspace-authorization.js";
import { requireSelfRepairAuthorization } from "./self-repair-authorization.js";
import type { SelfRepairGrant } from "../../src/intelligence/self-repair-authorization.js";

const WORKSPACE_MUTATION_LEASE_MS = 5 * 60 * 1000;

function stableJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function requireFenceStatus(
  result: Awaited<ReturnType<typeof renewOperationLease>>,
): void {
  if (result.status !== "renewed") {
    throw new Error("The workspace write lease is no longer valid. The workspace is blocked until its operation state is reconciled.");
  }
}

export type WorkspaceOperation =
  | { status: "replay"; result: Record<string, unknown> }
  | {
      status: "claimed";
      operationId: string;
      renewBeforeWrite(): Promise<void>;
      complete(result: Record<string, unknown>): Promise<void>;
      fail(errorCode?: string): Promise<void>;
    };

/**
 * Claims a durable, replay-safe workspace writer slot before touching the
 * session sandbox. The Eve call ID is stable across retries of the same tool
 * call; a new model-issued call receives a distinct operation key.
 */
export async function beginWorkspaceOperation(
  ctx: SessionContext & { callId: string; messages?: readonly unknown[] },
  kind: "write_workspace_file" | "stage_repository_file" | "workspace_snapshot" | "workspace_restore",
  payload: unknown,
): Promise<WorkspaceOperation> {
  const caller = requireWorkspaceCaller(ctx);
  if (kind === "write_workspace_file" || kind === "stage_repository_file") {
    const requestedRepository = typeof payload === "object" && payload !== null &&
      "repository" in payload && typeof payload.repository === "string"
      ? payload.repository : null;
    if (!requestedRepository) throw new Error("A repository-bound workspace mutation is required.");
    await requireCallerWorkspaceRepository(ctx, requestedRepository);
  }
  let selfRepairGrant: SelfRepairGrant | null = null;
  let selfRepairTargetPath: string | null = null;
  if (kind === "write_workspace_file" || kind === "stage_repository_file") {
    if (!ctx.messages) {
      throw new Error("Eve conversation history is unavailable. Workspace writes are denied.");
    }
    const authorization = {
      sessionId: ctx.session.id,
      messages: ctx.messages,
      actorId: `${caller.tenantId}:${caller.userSubject}`,
      resourceScope: `workspace:${caller.workspaceId}`,
      action: "modify_workspace_files" as const,
    };
    try {
      requireBuildAuthorization(
        authorization.sessionId,
        authorization.messages,
        authorization.actorId,
        authorization.resourceScope,
        authorization.action,
      );
    } catch (buildAuthorizationError) {
      try {
        const targetPath = typeof payload === "object" && payload !== null &&
          "path" in payload && typeof payload.path === "string"
          ? payload.path
          : undefined;
        selfRepairGrant = requireSelfRepairAuthorization({ ...authorization, targetPath });
        selfRepairTargetPath = targetPath ?? null;
      } catch (repairAuthorizationError) {
        if (
          repairAuthorizationError instanceof Error &&
          repairAuthorizationError.message.includes("outside the self-repair file policy")
        ) throw repairAuthorizationError;
        throw buildAuthorizationError;
      }
    }
  }
  // Defense in depth: the trusted repair grant and the operation payload must
  // identify the same exact file before a durable write operation is claimed.
  if (
    selfRepairGrant &&
    (!selfRepairTargetPath || selfRepairGrant.targetPath !== selfRepairTargetPath)
  ) {
    throw new Error("The self-repair grant does not authorize this exact workspace file.");
  }
  const databaseScope = {
    userSubject: caller.userSubject,
    tenantId: caller.tenantId,
    workspaceId: caller.workspaceId,
  };
  if (caller.tenantRole === "viewer") {
    throw new Error("An active workspace member with write access is required to modify workspace files or checkpoints.");
  }
  if (!ctx.callId || ctx.callId.length > 255) {
    throw new Error("The current Eve tool call has no valid idempotency identity.");
  }

  const payloadHash = sha256(stableJson(payload));
  const operationKey = sha256(`${ctx.session.id}\u0000${ctx.callId}\u0000${kind}`);

  let claim: Awaited<ReturnType<typeof claimOperation>>;
  let registeredSessionId: string | null = null;
  try {
    claim = await withAuthenticatedWorkspaceTransaction(databaseScope, async (client) => {
      if (kind === "write_workspace_file" || kind === "stage_repository_file") {
        await requireExternalAgentGrantIfNeeded(ctx, caller, client, "patch.submit");
      } else if (kind === "workspace_snapshot" || kind === "workspace_restore") {
        await requireExternalAgentGrantIfNeeded(ctx, caller, client, "project.control");
      }
      const session = await findRegisteredAgentSession(client, {
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
        userSubject: caller.userSubject,
        eveSessionId: ctx.session.id,
      });
      if (!session) {
        throw new Error("Register this Eve session to the active workspace before writing files.");
      }
      registeredSessionId = session.id;
      const operation = await claimOperation(client, {
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
        userSubject: caller.userSubject,
        sessionId: session.id,
        operationKey,
        payloadHash,
        kind,
        approvalId: null,
        leaseDurationMs: WORKSPACE_MUTATION_LEASE_MS,
      });
      if (selfRepairGrant && operation.status === "claimed") {
        await client.query(
          `INSERT INTO app.audit_events (
             tenant_id, actor_subject, session_id, workspace_id, operation_id,
             event_type, details
           ) VALUES (
             $1::uuid, $2, $3::uuid, $4::uuid, $5::uuid,
             'workspace.self_repair_write_authorized',
             jsonb_build_object(
               'taskId', $6,
               'reportSha256', $7,
               'targetPath', $8,
               'action', 'modify_workspace_files'
             )
           )`,
          [
            caller.tenantId,
            caller.userSubject,
            session.id,
            caller.workspaceId,
            operation.operationId,
            selfRepairGrant.taskId,
            sha256(selfRepairGrant.reportSummary),
            selfRepairTargetPath,
          ],
        );
      }
      return operation;
    });
  } catch (error) {
    const databaseCode = typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
    if (
      databaseCode === "55P03" ||
      (error instanceof Error && error.message.toLowerCase().includes("lock timeout"))
    ) {
      throw new Error("A workspace snapshot is being collected. Wait for it to finish before making another change.");
    }
    throw error;
  }

  if (claim.status === "terminal") {
    if (claim.terminalStatus === "succeeded" && claim.resultRef) {
      return { status: "replay", result: claim.resultRef };
    }
    throw new Error("This workspace operation has already ended without a reusable successful result.");
  }
  if (claim.status !== "claimed") {
    const messages = {
      already_running: "This workspace operation is already running. Wait for it to finish before making another change.",
      workspace_busy: "Another workspace write is in progress. Wait for it to finish before making another change.",
      workspace_quarantined: "This workspace is quarantined and cannot be modified.",
      needs_reconciliation: "A previous workspace write may have been interrupted. The workspace is quarantined pending reconciliation.",
    } as const;
    throw new Error(messages[claim.status]);
  }

  if (!registeredSessionId) {
    throw new Error("The registered Eve session identity could not be verified for this workspace operation.");
  }
  const auditSessionId = registeredSessionId;
  const fence: OperationFenceInput = {
    tenantId: caller.tenantId,
    workspaceId: caller.workspaceId,
    userSubject: caller.userSubject,
    operationId: claim.operationId,
    fencingToken: claim.fencingToken,
  };

  return {
    status: "claimed",
    operationId: claim.operationId,
    async renewBeforeWrite() {
      const result = await withAuthenticatedWorkspaceTransaction(databaseScope, (client) =>
        renewOperationLease(client, { ...fence, leaseDurationMs: WORKSPACE_MUTATION_LEASE_MS }),
      );
      requireFenceStatus(result);
    },
    async complete(result) {
      const outcome = await withAuthenticatedWorkspaceTransaction(databaseScope, async (client) => {
        const finalized = await completeOperation(client, {
          ...fence,
          outcome: "succeeded",
          resultRef: result,
        });
        if (selfRepairGrant && finalized.status === "completed") {
          await client.query(
            `INSERT INTO app.audit_events (
               tenant_id, actor_subject, session_id, workspace_id, operation_id,
               event_type, details
             ) VALUES (
               $1::uuid, $2, $3::uuid, $4::uuid, $5::uuid,
               'workspace.self_repair_write_completed',
               jsonb_build_object(
                 'taskId', $6,
                 'reportSha256', $7,
                 'targetPath', $8,
                 'action', 'modify_workspace_files',
                 'outcome', 'succeeded'
               )
             )`,
            [caller.tenantId, caller.userSubject, auditSessionId, caller.workspaceId,
              claim.operationId, selfRepairGrant.taskId, sha256(selfRepairGrant.reportSummary),
              selfRepairTargetPath],
          );
        }
        return finalized;
      });
      if (
        outcome.status !== "completed" &&
        !(outcome.status === "terminal" && outcome.terminalStatus === "succeeded")
      ) {
        throw new Error("The workspace write could not be finalized under its current fencing token.");
      }
    },
    async fail(errorCode = "workspace_mutation_failed") {
      const outcome = await withAuthenticatedWorkspaceTransaction(databaseScope, async (client) => {
        const finalized = await completeOperation(client, {
          ...fence,
          outcome: "failed",
          errorCode,
        });
        if (selfRepairGrant && finalized.status === "completed") {
          await client.query(
            `INSERT INTO app.audit_events (
               tenant_id, actor_subject, session_id, workspace_id, operation_id,
               event_type, details
             ) VALUES (
               $1::uuid, $2, $3::uuid, $4::uuid, $5::uuid,
               'workspace.self_repair_write_failed',
               jsonb_build_object(
                 'taskId', $6,
                 'reportSha256', $7,
                 'targetPath', $8,
                 'action', 'modify_workspace_files',
                 'outcome', 'failed',
                 'errorCode', $9
               )
             )`,
            [caller.tenantId, caller.userSubject, auditSessionId, caller.workspaceId,
              claim.operationId, selfRepairGrant.taskId, sha256(selfRepairGrant.reportSummary),
              selfRepairTargetPath, errorCode],
          );
        }
        return finalized;
      });
      if (
        outcome.status !== "completed" &&
        !(outcome.status === "terminal" && outcome.terminalStatus === "failed")
      ) {
        throw new Error("The failed workspace operation could not be finalized.");
      }
    },
  };
}

export async function getCallerWorkspaceDatabaseRevision(
  ctx: SessionContext,
): Promise<number> {
  const caller = requireWorkspaceCaller(ctx);
  const databaseScope = {
    userSubject: caller.userSubject,
    tenantId: caller.tenantId,
    workspaceId: caller.workspaceId,
  };
  return withAuthenticatedWorkspaceTransaction(databaseScope, (client) =>
    getWorkspaceDatabaseRevision(
      client,
      caller.tenantId,
      caller.workspaceId,
      caller.userSubject,
    ),
  );
}

/**
 * Holds a shared database row lock while collecting an immutable workspace
 * snapshot. Durable writers require an UPDATE lock on the same workspace row,
 * so they cannot change files until the snapshot has been fully read.
 */
export async function withWorkspaceSnapshotLock<T>(
  ctx: SessionContext,
  expectedDatabaseRevision: number,
  collectSnapshot: () => Promise<T>,
): Promise<T> {
  if (!Number.isSafeInteger(expectedDatabaseRevision) || expectedDatabaseRevision < 0) {
    throw new Error("The approved durable workspace revision is invalid.");
  }
  const caller = requireWorkspaceCaller(ctx);
  const databaseScope = {
    userSubject: caller.userSubject,
    tenantId: caller.tenantId,
    workspaceId: caller.workspaceId,
  };
  if (caller.tenantRole === "viewer") {
    throw new Error("An active workspace member with write access is required to run project code.");
  }
  return withAuthenticatedWorkspaceTransaction(databaseScope, async (client, access) => {
    await requireExternalAgentGrantIfNeeded(ctx, caller, client, "patch.submit");
    if (access.role === "viewer") {
      throw new Error("An active workspace member with write access is required to run project code.");
    }

    const workspaceResult = await client.query(
      `SELECT
         revision::text AS revision,
         active_operation_id AS "activeOperationId",
         (lease_expires_at > now()) AS "leaseValid"
       FROM app.workspaces
       WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'active'
       FOR SHARE`,
      [caller.tenantId, caller.workspaceId],
    );
    const workspace = workspaceResult.rows[0] as {
      revision?: unknown;
      activeOperationId?: unknown;
      leaseValid?: unknown;
    } | undefined;
    const revision = typeof workspace?.revision === "string"
      ? Number(workspace.revision)
      : NaN;
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new Error("The durable workspace revision could not be verified.");
    }
    if (revision !== expectedDatabaseRevision) {
      throw new Error("The workspace changed after approval. Read a fresh durable revision and request approval again.");
    }
    if (workspace?.activeOperationId !== null && workspace?.activeOperationId !== undefined) {
      if (workspace.leaseValid === true) {
        throw new Error("Another workspace operation is active. Wait for it to finish before collecting a snapshot.");
      }
      throw new Error("A workspace operation lease expired. Reconciliation is required before collecting a snapshot.");
    }

    const session = await findRegisteredAgentSession(client, {
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      eveSessionId: ctx.session.id,
    });
    if (!session) {
      throw new Error("Register the current Eve session before collecting a workspace snapshot.");
    }
    return collectSnapshot();
  }, { statementTimeoutMs: 10_000, lockTimeoutMs: 5_000 });
}

export async function getCallerWorkspaceDatabaseRevisionState(
  ctx: SessionContext,
): Promise<{ revision: number; stable: boolean; leaseValid: boolean | null; repositoryCommit: string | null; repository: string }> {
  const caller = requireWorkspaceCaller(ctx);
  const databaseScope = {
    userSubject: caller.userSubject,
    tenantId: caller.tenantId,
    workspaceId: caller.workspaceId,
  };
  return withAuthenticatedWorkspaceTransaction(databaseScope, (client) =>
    getWorkspaceDatabaseRevisionState(
      client,
      caller.tenantId,
      caller.workspaceId,
      caller.userSubject,
    ),
  );
}


/** Confirms a tool argument is bound to the caller's currently authorized workspace. */
export async function requireCallerWorkspaceRepository(
  ctx: SessionContext,
  repository: string,
): Promise<void> {
  const requestedRepository = parseRepositoryTarget(repository).canonical;
  const workspace = await getCallerWorkspaceDatabaseRevisionState(ctx);
  if (workspace.repository !== requestedRepository) {
    throw new Error("The requested repository does not match the caller's selected workspace.");
  }
}
