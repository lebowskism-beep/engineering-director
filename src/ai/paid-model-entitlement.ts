/**
 * Paid model billing is not integrated yet. Keep hosted model access closed
 * until a trusted subscription provider can verify an active entitlement.
 * Do not replace this with a client-controlled flag or provider API key check.
 */
export function hasActivePaidModelSubscription(): boolean {
  return false;
}
