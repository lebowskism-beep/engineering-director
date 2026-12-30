import { createHash, randomUUID } from "node:crypto";
import { findActiveTenantMembership, isValidTenantId } from "./tenant-memberships.js";
import type { DatabaseTransactionClient } from "./transaction.js";
import { parseRepositoryTarget } from "../security/repository-target.js";

export type WorkspaceProvisioningErrorCode =
  | "invalid_input"
  | "not_authorized"
  | "idempotency_conflict"
  | "workspace_creation_incomplete"
  | "workspace_not_found"
  | "storage_invariant";

export class WorkspaceProvisioningError extends Error {
  constructor(
    readonly code: WorkspaceProvisioningErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceProvisioningError";
  }
}

export interface CreateWorkspaceInput {
  tenantId: string;
  userSubject: string;
  requestKey: string;
  repository: string;
}

export interface CreateWorkspaceResult {
  tenantId: string;
  workspaceId: string;
  repositoryUrl: string;
  status: "active" | "quarantined" | "archived";
  created: boolean;
}

interface WorkspaceCreationRequestRow {
  payloadHash: string;
  status: "pending" | "completed";
  workspaceId: string | null;
  repositoryUrl: string | null;
  workspaceStatus: "active" | "quarantined" | "archived" | null;
}

function validateOpaqueIdentifier(
  value: string,
  name: string,
  maxLength: number,
): void {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > maxLength ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new WorkspaceProvisioningError("invalid_input", `${name} is invalid.`);
  }
}

/**
 * Creates a tenant-owned workspace from a validated GitHub repository.
 *
 * The user identity and tenant must come from the verified Eve session
 * context, never from model arguments. Run inside the corresponding authenticated transaction.
 */
export async function createWorkspaceForUser(
  client: DatabaseTransactionClient,
  input: CreateWorkspaceInput,
): Promise<CreateWorkspaceResult> {
  if (!isValidTenantId(input.tenantId)) {
    throw new WorkspaceProvisioningError("invalid_input", "tenantId is invalid.");
  }
  validateOpaqueIdentifier(input.userSubject, "userSubject", 255);
  validateOpaqueIdentifier(input.requestKey, "requestKey", 200);

  let repositoryUrl: string;
  try {
    const target = parseRepositoryTarget(input.repository);
    repositoryUrl = `https://github.com/${target.canonical}`;
  } catch {
    throw new WorkspaceProvisioningError(
      "invalid_input",
      "A valid GitHub owner/repository target is required.",
    );
  }

  const membership = await findActiveTenantMembership(
    client,
    input.tenantId,
    input.userSubject,
  );
  if (!membership || membership.role === "viewer") {
    throw new WorkspaceProvisioningError(
      "not_authorized",
      "An active tenant member with workspace creation permission is required.",
    );
  }

  const payloadHash = createHash("sha256")
    .update(JSON.stringify({ repositoryUrl }), "utf8")
    .digest("hex");

  const reservation = await client.query(
    `INSERT INTO app.workspace_creation_requests (
       tenant_id, user_subject, request_key, payload_hash
     ) VALUES ($1::uuid, $2, $3, $4)
     ON CONFLICT (tenant_id, user_subject, request_key) DO NOTHING
     RETURNING request_key`,
    [input.tenantId, input.userSubject, input.requestKey, payloadHash],
  );
  const ownsReservation = reservation.rowCount === 1;

  const requestResult = await client.query(
    `SELECT
       r.payload_hash AS "payloadHash",
       r.status,
       r.workspace_id AS "workspaceId",
       w.repository_url AS "repositoryUrl",
       w.status AS "workspaceStatus"
     FROM app.workspace_creation_requests r
     LEFT JOIN app.workspaces w
       ON w.tenant_id = r.tenant_id
      AND w.id = r.workspace_id
     WHERE r.tenant_id = $1::uuid
       AND r.user_subject = $2
       AND r.request_key = $3
     FOR UPDATE OF r`,
    [input.tenantId, input.userSubject, input.requestKey],
  );
  const request = requestResult.rows[0] as WorkspaceCreationRequestRow | undefined;
  if (!request) {
    throw new WorkspaceProvisioningError(
      "storage_invariant",
      "Workspace creation reservation could not be read back.",
    );
  }
  if (request.payloadHash !== payloadHash) {
    throw new WorkspaceProvisioningError(
      "idempotency_conflict",
      "This workspace creation key is already bound to a different repository.",
    );
  }

  if (request.status === "completed") {
    if (
      !request.workspaceId ||
      !request.repositoryUrl ||
      !request.workspaceStatus
    ) {
      throw new WorkspaceProvisioningError(
        "workspace_not_found",
        "The workspace recorded by this request is missing.",
      );
    }
    return {
      tenantId: input.tenantId,
      workspaceId: request.workspaceId,
      repositoryUrl: request.repositoryUrl,
      status: request.workspaceStatus,
      created: false,
    };
  }

  if (request.status !== "pending" || !ownsReservation) {
    throw new WorkspaceProvisioningError(
      "workspace_creation_incomplete",
      "An earlier workspace creation attempt did not finish. Manual reconciliation is required.",
    );
  }

  const workspaceId = randomUUID();
  await client.query(
    `INSERT INTO app.workspaces (
       id, tenant_id, created_by_subject, repository_url
     ) VALUES ($1::uuid, $2::uuid, $3, $4)`,
    [workspaceId, input.tenantId, input.userSubject, repositoryUrl],
  );

  const completed = await client.query(
    `UPDATE app.workspace_creation_requests
     SET workspace_id = $4::uuid,
         status = 'completed'
     WHERE tenant_id = $1::uuid
       AND user_subject = $2
       AND request_key = $3
       AND payload_hash = $5
       AND status = 'pending'
     RETURNING workspace_id`,
    [
      input.tenantId,
      input.userSubject,
      input.requestKey,
      workspaceId,
      payloadHash,
    ],
  );
  if (completed.rowCount !== 1) {
    throw new WorkspaceProvisioningError(
      "storage_invariant",
      "Workspace creation reservation could not be finalized.",
    );
  }

  await client.query(
    `INSERT INTO app.audit_events (
       tenant_id, actor_subject, workspace_id, event_type, details
     ) VALUES (
       $1::uuid, $2, $3::uuid, 'workspace.created',
       jsonb_build_object('repositoryUrl', $4::text, 'requestKey', $5::text)
     )`,
    [input.tenantId, input.userSubject, workspaceId, repositoryUrl, input.requestKey],
  );

  return {
    tenantId: input.tenantId,
    workspaceId,
    repositoryUrl,
    status: "active",
    created: true,
  };
}
