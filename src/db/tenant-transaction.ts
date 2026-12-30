import { resolveActiveTenantForUser } from "../web/tenant-context.js";
import type { ActiveTenantMembership } from "./tenant-memberships.js";
import {
  setDatabaseTransactionIdentityContext,
  withDatabaseTransactionContext,
  type DatabaseTransactionClient,
  type DatabaseTransactionOptions,
} from "./transaction.js";
import type { DatabaseIdentityContext } from "./signed-context.js";

export interface AuthenticatedTenantScope {
  /** Verified provider subject obtained by the server-side authentication boundary. */
  userSubject: string;
  /** Untrusted selection hint, validated against live membership in this transaction. */
  tenantId?: string | null;
}

export type DatabaseContextTransactionRunner = <T>(
  context: DatabaseIdentityContext,
  work: (client: DatabaseTransactionClient) => Promise<T>,
  options?: DatabaseTransactionOptions,
) => Promise<T>;

export type TenantMembershipResolver = typeof resolveActiveTenantForUser;
export type TenantContextInstaller = typeof setDatabaseTransactionIdentityContext;

/**
 * Runs tenant-scoped work in one transaction.
 *
 * The transaction begins with a signed subject context so the database can
 * expose only the caller's own active membership records. The selected tenant
 * is then resolved from live membership rows, and the same transaction is
 * promoted to a signed tenant context before protected work executes.
 *
 * A tenant header or caller-supplied tenant ID is only a selection hint. It
 * never grants authority by itself. This helper establishes scope, not domain
 * permissions; callers must still enforce operation-specific roles.
 */
export function createDatabaseTenantTransactionRunner(
  runContextTransaction: DatabaseContextTransactionRunner = withDatabaseTransactionContext,
  installIdentityContext: TenantContextInstaller = setDatabaseTransactionIdentityContext,
  resolveTenant: TenantMembershipResolver = resolveActiveTenantForUser,
) {
  return async function withAuthenticatedTenantTransaction<T>(
    scope: AuthenticatedTenantScope,
    work: (
      client: DatabaseTransactionClient,
      membership: ActiveTenantMembership,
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
        await installIdentityContext(client, {
          kind: "tenant",
          userSubject: scope.userSubject,
          tenantId: membership.tenantId,
        });
        return work(client, membership);
      },
      options,
    );
  };
}

export const withAuthenticatedTenantTransaction =
  createDatabaseTenantTransactionRunner();
