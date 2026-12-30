import {
  isValidTenantId,
  listActiveTenantMemberships,
  type ActiveTenantMembership,
} from "../db/tenant-memberships.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";

export type TenantSelectionErrorCode =
  | "invalid_tenant"
  | "tenant_selection_required"
  | "tenant_not_found";

export class TenantSelectionError extends Error {
  constructor(
    readonly code: TenantSelectionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TenantSelectionError";
  }
}

/**
 * Resolve a tenant selection hint against the caller's live memberships.
 * The hint is never authorization by itself; the membership query is.
 */
export async function resolveActiveTenantForUser(
  client: DatabaseTransactionClient,
  userSubject: string,
  selectedTenantId?: string | null,
): Promise<ActiveTenantMembership> {
  const selected = selectedTenantId?.trim() ?? "";
  if (selected && !isValidTenantId(selected)) {
    throw new TenantSelectionError("invalid_tenant", "The selected organization is invalid.");
  }

  const memberships = await listActiveTenantMemberships(client, userSubject);
  if (selected) {
    const membership = memberships.find((item) => item.tenantId === selected);
    if (!membership) {
      throw new TenantSelectionError(
        "tenant_not_found",
        "You do not have access to the selected organization.",
      );
    }
    return membership;
  }

  if (memberships.length === 1) return memberships[0]!;
  if (memberships.length > 1) {
    throw new TenantSelectionError(
      "tenant_selection_required",
      "Choose one of your organizations before continuing.",
    );
  }
  throw new TenantSelectionError(
    "tenant_not_found",
    "No active organization is available for this account.",
  );
}
