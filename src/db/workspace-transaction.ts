import { findWorkspaceAccess, type ActiveWorkspaceAccess } from "./workspaces.js";
import { resolveActiveTenantForUser } from "../web/tenant-context.js";
import {
  setDatabaseTransactionIdentityContext,
  withDatabaseTransactionContext,
  type DatabaseTransactionClient,
  type DatabaseTransactionOptions,
} from "./transaction.js";
import type { DatabaseIdentityContext } from "./signed-context.js";

export interface AuthenticatedWorkspaceScope {
  /** Verified provider subject obtained by the server-side authentication boundary. */
  userSubject: string;
  tenantId?: string | null;
  workspaceId: string;
}

export type DatabaseContextTransactionRunner = <T>(
  context: DatabaseIdentityContext,
  work: (client: DatabaseTransactionClient) => Promise<T>,
  options?: DatabaseTransactionOptions,
) => Promise<T>;

export type WorkspaceAccessLookup = typeof findWorkspaceAccess;
export type WorkspaceTenantResolver = typeof resolveActiveTenantForUser;

export class WorkspaceAccessError extends Error {
  constructor() {
    super("An active workspace membership is required for this transaction.");
    this.name = "WorkspaceAccessError";
  }
}
export type WorkspaceContextInstaller = typeof setDatabaseTransactionIdentityContext;

/**
 * Runs a workspace operation with a signed subject context first, resolves live
 * membership, then promotes the same transaction to tenant/workspace scope.
 * The database verifier checks and locks the active workspace before work runs.
 *
 * This is a propagation primitive, not a substitute for domain authorization:
 * callers must still enforce their required workspace role and operation rules.
 * The subject context must be supported by narrowly scoped membership-discovery
 * policies before RLS is enabled. Do not pass request/tool-supplied subjects.
 */
export function createDatabaseWorkspaceTransactionRunner(
  runContextTransaction: DatabaseContextTransactionRunner = withDatabaseTransactionContext,
  lookupWorkspaceAccess: WorkspaceAccessLookup = findWorkspaceAccess,
  installIdentityContext: WorkspaceContextInstaller = setDatabaseTransactionIdentityContext,
  resolveTenant: WorkspaceTenantResolver = resolveActiveTenantForUser,
) {
  return async function withAuthenticatedWorkspaceTransaction<T>(
    scope: AuthenticatedWorkspaceScope,
    work: (
      client: DatabaseTransactionClient,
      access: ActiveWorkspaceAccess,
    ) => Promise<T>,
    options: DatabaseTransactionOptions = {},
  ): Promise<T> {
    return runContextTransaction(
      { kind: "subject", userSubject: scope.userSubject },
      async (client) => {
        const membership = await resolveTenant(
          client,
          scope.userSubject,
          scope.tenantId,
        );
        const tenantId = membership.tenantId;
        // Promote before reading workspace rows. Under forced RLS, the
        // database verifier validates the signed tenant/workspace claim and
        // exposes only an active workspace to the lookup below.
        await installIdentityContext(client, {
          kind: "tenant",
          userSubject: scope.userSubject,
          tenantId,
          workspaceId: scope.workspaceId,
        });

        const access = await lookupWorkspaceAccess(
          client,
          tenantId,
          scope.workspaceId,
          scope.userSubject,
        );
        if (!access || access.status !== "active") {
          throw new WorkspaceAccessError();
        }

        return work(client, access);
      },
      options,
    );
  };
}

export const withAuthenticatedWorkspaceTransaction =
  createDatabaseWorkspaceTransactionRunner();
