import { createHash } from "node:crypto";
import type { SessionContext } from "eve/context";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { findRegisteredAgentSession } from "../../src/db/agent-sessions.js";
import {
  claimOperation,
  completeOperation,
  renewOperationLease,
  type OperationFenceInput,
} from "../../src/db/operations.js";
import { withDatabaseTransaction } from "../../src/db/transaction.js";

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
  ctx: SessionContext & { callId: string },
  kind: "write_workspace_file" | "stage_repository_file",
  payload: unknown,
): Promise<WorkspaceOperation> {
  const caller = requireWorkspaceCaller(ctx);
  if (!ctx.callId || ctx.callId.length > 255) {
    throw new Error("The current Eve tool call has no valid idempotency identity.");
  }

  const payloadHash = sha256(stableJson(payload));
  const operationKey = sha256(`${ctx.session.id}\u0000${ctx.callId}\u0000${kind}`);

  const claim = await withDatabaseTransaction(async (client) => {
    const session = await findRegisteredAgentSession(client, {
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      eveSessionId: ctx.session.id,
    });
    if (!session) {
      throw new Error("Register this Eve session to the active workspace before writing files.");
    }
    return claimOperation(client, {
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
  });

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
      const result = await withDatabaseTransaction((client) =>
        renewOperationLease(client, fence),
      );
      requireFenceStatus(result);
    },
    async complete(result) {
      const outcome = await withDatabaseTransaction((client) =>
        completeOperation(client, {
          ...fence,
          outcome: "succeeded",
          resultRef: result,
        }),
      );
      if (
        outcome.status !== "completed" &&
        !(outcome.status === "terminal" && outcome.terminalStatus === "succeeded")
      ) {
        throw new Error("The workspace write could not be finalized under its current fencing token.");
      }
    },
    async fail(errorCode = "workspace_mutation_failed") {
      const outcome = await withDatabaseTransaction((client) =>
        completeOperation(client, {
          ...fence,
          outcome: "failed",
          errorCode,
        }),
      );
      if (
        outcome.status !== "completed" &&
        !(outcome.status === "terminal" && outcome.terminalStatus === "failed")
      ) {
        throw new Error("The failed workspace operation could not be finalized.");
      }
    },
  };
}
